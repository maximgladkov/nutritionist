import { useId } from "react";
import { STRIPE_STOPS, STRIPES, STRIPES_VIEWBOX } from "@/lib/brand-stripes";
import { cn } from "@/lib/utils";

// The logo's champagne-gold bands, as decoration in a card corner.
export function BrandStripes({ className, flipY = false }: { readonly className?: string; readonly flipY?: boolean }) {
  const id = useId();
  return (
    <svg
      aria-hidden="true"
      className={cn("pointer-events-none block", flipY && "-scale-y-100", className)}
      preserveAspectRatio="xMaxYMax meet"
      viewBox={`0 0 ${STRIPES_VIEWBOX.width} ${STRIPES_VIEWBOX.height}`}
    >
      <defs>
        {STRIPES.map((stripe, index) => (
          <linearGradient id={`${id}-${index}`} key={stripe.d} {...stripe.gradient}>
            {STRIPE_STOPS.map((stop) => (
              <stop key={stop.offset} offset={stop.offset} stopColor={stop.color} />
            ))}
          </linearGradient>
        ))}
      </defs>
      {STRIPES.map((stripe, index) => (
        <path d={stripe.d} fill={`url(#${id}-${index})`} key={stripe.d} opacity={stripe.opacity} />
      ))}
    </svg>
  );
}
