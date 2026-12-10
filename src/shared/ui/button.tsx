import { cva, type VariantProps } from "class-variance-authority";
import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "@/shared/lib/cn";

/** Botón (estilo Shadcn/UI) con los colores de marca y objetivo táctil de 44 px. */
export const buttonVariants = cva(
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-[0.625rem] px-5 font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60",
  {
    variants: {
      variant: {
        primary: "bg-koinonos-secondary text-white hover:bg-[#156a70]",
        cta: "bg-koinonos-accent text-koinonos-primary hover:bg-[#e89a55]",
        ghost: "border border-koinonos-border bg-white text-koinonos-primary hover:bg-koinonos-bg",
        danger: "bg-light-red text-white hover:bg-[#912018]",
        link: "min-h-0 px-0 text-koinonos-secondary underline underline-offset-4 hover:text-koinonos-primary",
      },
      size: { md: "", lg: "min-h-12 px-6 text-lg", sm: "min-h-9 px-3 text-sm" },
      block: { true: "w-full" },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, block, ...props }, ref) => (
  <button ref={ref} className={cn(buttonVariants({ variant, size, block }), className)} {...props} />
));
Button.displayName = "Button";
