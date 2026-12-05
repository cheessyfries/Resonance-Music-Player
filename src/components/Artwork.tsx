import { Disc3 } from 'lucide-react';
import { useEffect, useState } from 'react';

interface ArtworkProps {
  src?: string;
  alt: string;
  sizeClass?: string;
  roundedClass?: string;
  iconSize?: number;
  className?: string;
}

export function Artwork({
  src,
  alt,
  sizeClass = 'w-12 h-12',
  roundedClass = 'rounded-xl',
  iconSize = 20,
  className = '',
}: ArtworkProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (src && !failed) {
    return (
      <div
        className={`${sizeClass} ${roundedClass} relative shrink-0 overflow-hidden bg-black border border-white/[0.14] ${className}`}
      >
        <img
          src={src}
          alt={alt}
          onError={() => setFailed(true)}
          className="absolute inset-0 w-full h-full object-cover block"
        />
      </div>
    );
  }

  return (
    <div
      className={`${sizeClass} ${roundedClass} relative shrink-0 flex items-center justify-center bg-black border border-white/[0.14] ${className}`}
      aria-label={alt}
    >
      <Disc3 size={iconSize} strokeWidth={1.25} className="text-white/35" />
    </div>
  );
}
