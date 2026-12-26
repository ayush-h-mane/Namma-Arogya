# Namma Arogya — AWS Security Provisioning Script (Project 729077033117 | Selected Region: ap-south-1)
# Run ONLY after explicit approval from the project owner.
# Prerequisites: validated policies in infrastructure/security/*.json and AWS CLI v2.

param(
  [string]$Profile = "namma-arogya-aws",
  [string]$Region = "ap-south-1",
  [string]$AwsBin = "C:\Users\admin\AppData\Local\Programs\Amazon\AWSCLIV2\aws.exe",
  [int]$DbBackupRetentionDays = 7
)

$ErrorActionPreference = "Stop"

Write-Host "1. Applying validated S3 HTTPS + encryption policy to production reports bucket..."
& $AwsBin s3api put-bucket-policy `
  --bucket namma-arogya-reports-prod-729077033117-ap-south-1-an `
  --policy file://infrastructure/security/s3-prod-bucket-policy.json `
  --profile $Profile --region $Region

Write-Host "2. Setting 90-day retention on Namma Arogya production CloudWatch log groups..."
$logGroups = @(
  "/aws/amplifygen3/namma-arogya/production/access-logs",
  "/aws/amplifygen3/namma-arogya/production/database-logs",
  "/aws/amplifygen3/namma-arogya/production/waf",
  "/aws/amplifygen3/namma-arogya/production/runtime-logs.local"
)
foreach ($lg in $logGroups) {
  & $AwsBin logs put-retention-policy --log-group-name $lg --retention-in-days 90 --profile $Profile --region $Region
}

Write-Host "3. Creating SNS security alerts topic + CloudWatch SIEM metric filters & alarms..."
$topicArn = (& $AwsBin sns create-topic --name namma-arogya-security-alerts --profile $Profile --region $Region --query TopicArn --output text).Trim()

& $AwsBin logs put-metric-filter `
  --log-group-name "/aws/amplifygen3/namma-arogya/production/runtime-logs.local" `
  --filter-name "NammaArogyaSiemAlerts" `
  --filter-pattern '{ $.event = "siem_security_alert" }' `
  --metric-transformations "metricName=SiemSecurityAlerts,metricNamespace=NammaArogya/Security,metricValue=1,defaultValue=0" `
  --profile $Profile --region $Region

& $AwsBin logs put-metric-filter `
  --log-group-name "/aws/amplifygen3/namma-arogya/production/waf" `
  --filter-name "NammaArogyaWafBlocks" `
  --filter-pattern '{ $.action = "BLOCK" }' `
  --metric-transformations "metricName=WafBlockedRequests,metricNamespace=NammaArogya/Security,metricValue=1,defaultValue=0" `
  --profile $Profile --region $Region

& $AwsBin cloudwatch put-metric-alarm `
  --alarm-name "NammaArogya-SIEM-HighSeverityAlerts" `
  --alarm-description "Triggers when IDS/IPS or runtime security alerts spike on production." `
  --metric-name "SiemSecurityAlerts" `
  --namespace "NammaArogya/Security" `
  --statistic Sum `
  --period 300 `
  --threshold 5 `
  --comparison-operator GreaterThanOrEqualToThreshold `
  --evaluation-periods 1 `
  --treat-missing-data notBreaching `
  --alarm-actions $topicArn `
  --profile $Profile --region $Region

& $AwsBin cloudwatch put-metric-alarm `
  --alarm-name "NammaArogya-WAF-BlockSpike" `
  --alarm-description "Triggers when CloudFront WAF blocks >= 25 requests in 5 minutes." `
  --metric-name "WafBlockedRequests" `
  --namespace "NammaArogya/Security" `
  --statistic Sum `
  --period 300 `
  --threshold 25 `
  --comparison-operator GreaterThanOrEqualToThreshold `
  --evaluation-periods 1 `
  --treat-missing-data notBreaching `
  --alarm-actions $topicArn `
  --profile $Profile --region $Region

Write-Host "4. Increasing Amplify Gen 3 production PostgreSQL backup retention to $DbBackupRetentionDays days..."
& $AwsBin amplifygen3 env edit -e production --backup-retention-days $DbBackupRetentionDays --profile $Profile --region $Region

Write-Host "5. Creating AWS Backup vault & IAM backup role in $Region..."
& $AwsBin backup create-backup-vault --backup-vault-name namma-arogya-backup-vault --profile $Profile --region $Region 2>$null
& $AwsBin iam create-role `
  --role-name NammaArogyaS3BackupRole `
  --assume-role-policy-document file://infrastructure/security/aws-backup-role-trust.json `
  --profile $Profile --region $Region 2>$null
& $AwsBin iam put-role-policy `
  --role-name NammaArogyaS3BackupRole `
  --policy-name NammaArogyaS3BackupScopedPolicy `
  --policy-document file://infrastructure/security/aws-backup-role-policy.json `
  --profile $Profile --region $Region

Write-Host "Done. Next: create daily AWS Backup plan targeting namma-arogya-reports-prod-729077033117-ap-south-1-an in AWS Console / CLI and subscribe your security email to SNS topic $topicArn."
