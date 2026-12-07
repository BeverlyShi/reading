import { Popover as PopoverPrimitive } from "@base-ui/react/popover"
import { cn } from "@/lib/utils"
import { YieldDragRegion } from "@/lib/dragRegionYield"

function Popover({ ...props }: PopoverPrimitive.Root.Props) {
  return <PopoverPrimitive.Root {...props} />
}

function PopoverTrigger({ ...props }: PopoverPrimitive.Trigger.Props) {
  return <PopoverPrimitive.Trigger {...props} />
}

function PopoverContent({
  className,
  positionerClassName,
  side = "bottom",
  align = "end",
  sideOffset = 8,
  ...props
}: PopoverPrimitive.Popup.Props &
  Pick<PopoverPrimitive.Positioner.Props, "side" | "align" | "sideOffset"> & {
    /** 定位层的额外样式（如锚点被藏起来时整块不显示：data-[anchor-hidden]:hidden） */
    positionerClassName?: string
  }) {
  return (
    <PopoverPrimitive.Portal>
      <YieldDragRegion />
      <PopoverPrimitive.Positioner
        className={cn("isolate z-50 outline-none", positionerClassName)}
        side={side}
        align={align}
        sideOffset={sideOffset}
      >
        <PopoverPrimitive.Popup
          data-slot="popover-content"
          className={cn(
            "w-[270px] rounded-xl border border-border-soft bg-background/90 backdrop-blur-xl shadow-xl outline-none",
            "data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95",
            "data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            "data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2",
            className
          )}
          {...props}
        />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  )
}

export { Popover, PopoverTrigger, PopoverContent }
