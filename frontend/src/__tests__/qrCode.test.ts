import { describe, expect, it } from "vitest";

import { generateQrMatrix, qrMatrixToSvgPath } from "../lib/qrCode";

describe("Local zero-PHI QR Code Version 2-M encoder", () => {
  it("generates a spec-compliant 25x25 Version 2-M matrix for a Namma Arogya Patient ID", () => {
    const matrix = generateQrMatrix("NA-37YZ-3HG6-G");
    expect(matrix).toHaveLength(25);
    for (const row of matrix) {
      expect(row).toHaveLength(25);
    }

    // Top-left finder pattern outer border & 3x3 center
    expect(matrix[0]![0]).toBe(true);
    expect(matrix[0]![6]).toBe(true);
    expect(matrix[6]![0]).toBe(true);
    expect(matrix[3]![3]).toBe(true);
    expect(matrix[1]![1]).toBe(false);
    expect(matrix[7]![0]).toBe(false); // white separator

    // Top-right & bottom-left finder centers
    expect(matrix[3]![21]).toBe(true);
    expect(matrix[21]![3]).toBe(true);

    // Alignment pattern centered at (18, 18)
    expect(matrix[18]![18]).toBe(true);
    expect(matrix[17]![18]).toBe(false);
    expect(matrix[16]![16]).toBe(true);
    expect(matrix[20]![20]).toBe(true);

    // Fixed dark module at (17, 8)
    expect(matrix[17]![8]).toBe(true);

    // Timing pattern alternates on row 6 and col 6
    expect(matrix[6]![8]).toBe(true);
    expect(matrix[6]![9]).toBe(false);
    expect(matrix[6]![10]).toBe(true);
    expect(matrix[8]![6]).toBe(true);
    expect(matrix[9]![6]).toBe(false);
  });

  it("produces deterministic SVG path with quiet zone and rejects overly long payloads", () => {
    const m1 = generateQrMatrix("NA-7K4M-9P2X-Q");
    const m2 = generateQrMatrix("NA-7K4M-9P2X-Q");
    const svg1 = qrMatrixToSvgPath(m1, 2);
    const svg2 = qrMatrixToSvgPath(m2, 2);

    expect(svg1.viewBoxSize).toBe(29);
    expect(svg1.pathData).toBe(svg2.pathData);
    expect(svg1.pathData.length).toBeGreaterThan(200);

    expect(() => generateQrMatrix("THIS-PAYLOAD-IS-MUCH-TOO-LONG-FOR-V2M")).toThrow();
  });
});
