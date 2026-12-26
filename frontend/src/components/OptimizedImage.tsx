interface OptimizedImageProps {
  src: string;
  webpSrc?: string;
  alt: string;
  width: number;
  height: number;
  className?: string;
  eager?: boolean;
}

/**
 * Renders WebP `<source type="image/webp" />` when provided, enforces `loading="lazy"`,
 * async decoding, and explicit intrinsic dimensions to prevent Cumulative Layout Shift (CLS).
 */
export function OptimizedImage({
  src,
  webpSrc,
  alt,
  width,
  height,
  className,
  eager = false,
}: OptimizedImageProps) {
  const derivedWebp = webpSrc ?? (/\.(png|jpe?g)$/i.test(src) ? src.replace(/\.(png|jpe?g)$/i, ".webp") : undefined);

  return (
    <picture>
      {derivedWebp && <source srcSet={derivedWebp} type="image/webp" />}
      <img
        src={src}
        alt={alt}
        width={width}
        height={height}
        loading={eager ? "eager" : "lazy"}
        decoding="async"
        className={className}
      />
    </picture>
  );
}
