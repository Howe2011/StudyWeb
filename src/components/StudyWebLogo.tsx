interface StudyWebLogoProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  alt?: string;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<StudyWebLogoProps['size']>, string> = {
  xs: 'h-6 w-6 rounded-md',
  sm: 'h-7 w-7 rounded-lg',
  md: 'h-9 w-9 rounded-xl',
  lg: 'h-14 w-14 rounded-2xl shadow-sm',
};

export function StudyWebLogo({
  size = 'sm',
  alt = '',
  className = '',
}: StudyWebLogoProps) {
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden border border-[color-mix(in_srgb,var(--e3)_22%,var(--line))] bg-[var(--card)] ${SIZE_CLASSES[size]} ${className}`.trim()}
      aria-hidden={alt ? undefined : true}
    >
      <img
        src="/assets/aistudio/Gemini_Generated_Image__1__2b84e7a7.png"
        alt={alt}
        draggable={false}
        className="h-full w-full scale-[1.24] object-contain select-none"
      />
    </span>
  );
}
