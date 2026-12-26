import type { PatientVitalsObservation } from "../lib/apiClient";

interface VitalsCardsProps {
  observations: PatientVitalsObservation[];
  showPatientHeader?: boolean;
}

export function VitalsCards({ observations, showPatientHeader = true }: VitalsCardsProps) {
  return (
    <div className="cs-record-list">
      {observations.map((v) => {
        const metrics: Array<{ label: string; value: string; unit: string }> = [];
        if (v.bp_systolic !== null && v.bp_diastolic !== null) {
          metrics.push({
            label: "Blood Pressure",
            value: `${v.bp_systolic}/${v.bp_diastolic}`,
            unit: "mmHg",
          });
        }
        if (v.pulse_bpm !== null) {
          metrics.push({ label: "Pulse", value: String(v.pulse_bpm), unit: "bpm" });
        }
        if (v.temperature_c !== null) {
          metrics.push({ label: "Temperature", value: String(v.temperature_c), unit: "°C" });
        }
        if (v.spo2_percent !== null) {
          metrics.push({ label: "SpO2", value: String(v.spo2_percent), unit: "%" });
        }
        if (v.weight_kg !== null) {
          metrics.push({ label: "Weight", value: String(v.weight_kg), unit: "kg" });
        }

        return (
          <article key={v.id} className="cs-record-item" data-testid="vital-observation-card">
            <div className="cs-record-header">
              <div>
                {showPatientHeader ? (
                  <>
                    <strong>{v.patient_name}</strong>{" "}
                    <code className="cs-contour-pill">{v.patient_namma_arogya_id}</code>
                  </>
                ) : (
                  <strong>Clinical Vitals Reading</strong>
                )}
                <div className="cs-muted" style={{ fontSize: "0.82rem", marginBottom: 0 }}>
                  Recorded by {v.recorded_by_nurse_name} · {v.clinic_name}
                </div>
              </div>
              <span className="cs-muted" style={{ fontSize: "0.8rem" }}>
                {new Date(v.recorded_at).toLocaleString()}
              </span>
            </div>

            {metrics.length > 0 && (
              <div className="cs-vitals-grid">
                {metrics.map((m) => (
                  <div key={m.label} className="cs-vital-tile">
                    <span className="cs-vital-label">{m.label}</span>
                    <div className="cs-vital-value">
                      {m.value} <span className="cs-vital-unit">{m.unit}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {v.observation_note && (
              <p className="cs-muted" style={{ margin: "0.6rem 0 0", fontSize: "0.86rem" }}>
                {v.observation_note}
              </p>
            )}
          </article>
        );
      })}
    </div>
  );
}
