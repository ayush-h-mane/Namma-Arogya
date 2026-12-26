/**
 * HTTP response compression helper supporting Brotli (`br`) and Gzip (`gzip`).
 */

import zlib from "node:zlib";

export const MIN_COMPRESS_BYTES = 1024;

export function chooseEncoding(acceptEncodingHeader: string): "br" | "gzip" | null {
  const lower = acceptEncodingHeader.toLowerCase();
  if (!lower) return null;
  if (/\bbr\b/.test(lower)) return "br";
  if (/\bgzip\b/.test(lower)) return "gzip";
  return null;
}

export function compressBufferSync(
  buf: Buffer,
  encoding: "br" | "gzip",
): Buffer {
  if (encoding === "br") {
    return zlib.brotliCompressSync(buf, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
      },
    });
  }
  return zlib.gzipSync(buf, { level: 5 });
}

export function compressBuffer(
  buf: Buffer,
  encoding: "br" | "gzip",
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (encoding === "br") {
      zlib.brotliCompress(
        buf,
        {
          params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
          },
        },
        (err, out) => {
          if (err) reject(err);
          else resolve(out);
        },
      );
      return;
    }
    zlib.gzip(buf, { level: 5 }, (err, out) => {
      if (err) reject(err);
      else resolve(out);
    });
  });
}
