import type { CSSProperties } from "react"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { Check, Info, LoaderCircle, TriangleAlert } from "@/components/ui/icons"

const Toaster = ({ ...props }: ToasterProps) => {
  return (
    <Sonner
      theme="light"
      className="toaster group"
      icons={{
        success: (
          <Check className="size-3.5" />
        ),
        info: (
          <Info className="size-3.5" />
        ),
        warning: (
          <TriangleAlert className="size-3.5" />
        ),
        error: (
          <TriangleAlert className="size-3.5" />
        ),
        loading: (
          <LoaderCircle className="size-3.5 animate-spin" />
        ),
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
        } as CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: "cn-toast",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
