import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { printPatientIdCard } from "../lib/printDocuments";
import { generateQrMatrix, qrMatrixToSvgPath } from "../lib/qrCode";

interface PatientIdQrCardProps {
  patientId: string;
  fullName: string;
  copied: boolean;
  onCopy: () => void;
}

export function PatientIdQrCard({
  patientId,
  fullName,
  copied,
  onCopy,
}: PatientIdQrCardProps) {
  const { t } = useTranslation();

  const qrSvg = useMemo(() => {
    const matrix = generateQrMatrix(patientId);
    return qrMatrixToSvgPath(matrix, 2);
  }, [patientId]);

  return (
    <section
      className="cs-card cs-id-card"
      aria-label="Namma Arogya Patient ID Card"
    >
      <div className="cs-id-card-main">
        <div className="cs-id-card-details">
          <span className="cs-eyebrow">{t("portal.patientIdTitle")}</span>
          <h1 className="cs-patient-id-value" data-testid="portal-namma-arogya-id">
            {patientId}
          </h1>
          <p className="cs-id-card-holder">{fullName}</p>
          <p className="cs-muted cs-id-card-hint">{t("portal.patientIdHint")}</p>
          <div className="cs-action-row">
            <button
              type="button"
              className="cs-btn cs-btn-secondary"
              onClick={onCopy}
            >
              {copied ? t("portal.copiedId") : t("portal.copyId")}
            </button>
            <button
              type="button"
              className="cs-btn cs-btn-secondary"
              onClick={() => printPatientIdCard({ fullName, patientId })}
            >
              {t("portal.printIdCard")}
            </button>
          </div>
        </div>

        <div className="cs-qr-frame" data-testid="patient-id-qr">
          <svg
            width="108"
            height="108"
            viewBox={`0 0 ${qrSvg.viewBoxSize} ${qrSvg.viewBoxSize}`}
            role="img"
            aria-label={`QR code for Patient ID ${patientId}`}
            shapeRendering="crispEdges"
          >
            <rect
              width={qrSvg.viewBoxSize}
              height={qrSvg.viewBoxSize}
              fill="#ffffff"
            />
            <path d={qrSvg.pathData} fill="#1f2925" />
          </svg>
          <span className="cs-qr-caption">{t("portal.qrCaption")}</span>
        </div>
      </div>
    </section>
  );
}
