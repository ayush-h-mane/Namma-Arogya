import { expect, it, vi } from "vitest";
import { printPatientIdCard } from "../lib/printDocuments";

it("prints the patient ID and QR in place and removes the print copy after closing", () => {
  const print = vi.spyOn(window, "print").mockImplementation(() => {});
  try {
    printPatientIdCard({ fullName: "Demo <Test>", patientId: "NA-7K4M-9P2X-Q" });
    const card = document.getElementById("na-print-id");
    expect(print).toHaveBeenCalledOnce();
    expect(card?.textContent).toContain("Demo <Test>");
    expect(card?.textContent).toContain("NA-7K4M-9P2X-Q");
    expect(card?.querySelector("svg[aria-label] path")).toBeTruthy();
    window.dispatchEvent(new Event("afterprint"));
    expect(document.getElementById("na-print-id")).toBeNull();
  } finally {
    print.mockRestore();
  }
});
