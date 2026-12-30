"""Check the rendered PDF in memory, including the actual printed QR payload."""
import sys

import cv2
import numpy as np
import pymupdf

expected = sys.argv[1]
with pymupdf.open(stream=sys.stdin.buffer.read(), filetype="pdf") as document:
    if len(document) != 1:
        raise ValueError("Expected a single page")
    page = document[0]
    text = page.get_text()
    if "Demo User" not in text or expected not in text or "Emergency Contact" in text:
        raise ValueError("Unexpected printed card content")
    image = page.get_pixmap(matrix=pymupdf.Matrix(3, 3), colorspace=pymupdf.csGRAY)
    pixels = np.frombuffer(image.samples, dtype=np.uint8).reshape(image.height, image.width)
    if cv2.QRCodeDetector().detectAndDecode(pixels)[0] != expected:
        raise ValueError("Printed QR did not decode to the synthetic ID")
