import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { printPatientIdCard } from "../lib/printDocuments";
import { generateQrMatrix, qrMatrixToSvgPath } from "../lib/qrCode";

interface PatientIdQrCardProps {
  patientId: string;
  fullName: string;
  copied?: boolean;
  onCopy?: () => void;
  clinician?: boolean;
}

export function PatientIdQrCard({
  patientId,
  fullName,
  copied: externalCopied,
  onCopy,
  clinician,
}: PatientIdQrCardProps) {
  const { t } = useTranslation();
  const [localCopied, setLocalCopied] = useState(false);
  const copied = externalCopied ?? localCopied;
  useEffect(() => {
    if (!localCopied) return;
    const timer = setTimeout(() => setLocalCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [localCopied]);
  const [qrExpanded, setQrExpanded] = useState(false);

  const qrSvg = useMemo(() => {
    const matrix = generateQrMatrix(patientId);
    return qrMatrixToSvgPath(matrix, 2);
  }, [patientId]);

  useEffect(() => {
    if (!qrExpanded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setQrExpanded(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [qrExpanded]);

  return (
    <>
      <section
        className="cs-card cs-id-card"
        aria-label="Namma Arogya Patient ID Card"
      >
        <div className="cs-id-card-main">
          <div className="cs-id-card-details">
            <span className="cs-eyebrow">{clinician ? "Namma Arogya Patient ID" : t("portal.patientIdTitle")}</span>
            <h1 className="cs-patient-id-value" data-testid="portal-namma-arogya-id">
              {patientId}
            </h1>
            <p className="cs-id-card-holder">{fullName}</p>
            <p className="cs-muted cs-id-card-hint">{clinician ? "Confirm the patient’s name and ID before entering clinical information." : t("portal.patientIdHint")}</p>
            <div className="cs-action-row">
              <button
                type="button"
                className={`cs-btn cs-btn-secondary ${copied ? "cs-btn-copied" : ""}`}
                onClick={onCopy ?? (() => navigator.clipboard?.writeText(patientId).then(() => setLocalCopied(true)).catch(() => setLocalCopied(false)))}
              >
                {copied ? (
                  <>
                    <svg
                      width="15"
                      height="15"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M20 6L9 17l-5-5" />
                    </svg>
                    {t("portal.copiedId")}
                  </>
                ) : (
                  t("portal.copyId")
                )}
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

          <button
            type="button"
            className="cs-qr-frame"
            data-testid="patient-id-qr"
            aria-label={t("portal.enlargeQr")}
            onClick={() => setQrExpanded(true)}
          >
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
          </button>
        </div>
      </section>

      {qrExpanded && (
        <div
          className="cs-qr-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Enlarged Patient ID QR Code"
          data-testid="patient-qr-modal"
          onClick={() => setQrExpanded(false)}
        >
          <div
            className="cs-qr-modal-card"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="cs-modal-close"
              data-testid="qr-modal-close"
              aria-label={t("app.closeWindow", "Close")}
              title={t("app.closeWindow", "Close")}
              onClick={() => setQrExpanded(false)}
            >
              &times;
            </button>
            <span className="cs-eyebrow">{clinician ? "Namma Arogya Patient ID" : t("portal.patientIdTitle")}</span>
            <p className="cs-patient-id-value" style={{ fontSize: "1.45rem" }}>
              {patientId}
            </p>
            <p className="cs-id-card-holder" style={{ marginBottom: 0 }}>
              {fullName}
            </p>
            <div className="cs-qr-modal-svg-wrap">
              <svg
                width="220"
                height="220"
                viewBox={`0 0 ${qrSvg.viewBoxSize} ${qrSvg.viewBoxSize}`}
                role="img"
                aria-label={`Enlarged QR code for Patient ID ${patientId}`}
                shapeRendering="crispEdges"
              >
                <rect
                  width={qrSvg.viewBoxSize}
                  height={qrSvg.viewBoxSize}
                  fill="#ffffff"
                />
                <path d={qrSvg.pathData} fill="#1f2925" />
              </svg>
            </div>
            <p className="cs-muted" style={{ fontSize: "0.84rem", marginBottom: "1rem" }}>
              {t("portal.qrCaption")}
            </p>
            <button
              type="button"
              className="cs-btn cs-btn-primary"
              style={{ width: "100%" }}
              onClick={() => setQrExpanded(false)}
            >
              {t("portal.closeQr")}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
