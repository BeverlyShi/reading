/**
 * Drawer：从屏幕一侧滑出的抽屉，样式照 shadcn 的 Drawer（https://ui.shadcn.com/docs/components/radix/drawer）。
 * 引擎用本仓库 ui 组件统一的 base-ui Dialog，不用 shadcn 那页的 vaul：vaul 1.1.2 的 `modal={false}` 没有透传给
 * 底层 radix Dialog，页面其余部分照样被 aria-hidden、焦点照样困在抽屉里，做不了「边看地图边写」的非模态侧栏。
 * base-ui 的 `modal={false}` 是真的非模态：不锁滚动、不困焦点、外面照常可点。
 * 字号守门：标题收到 text-sm（shadcn 原版的标题字号超出本仓库的字号档）。
 */

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { cn } from "@/lib/utils"

type Side = "top" | "bottom" | "left" | "right"

function Drawer(props: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root {...props} />
}

function DrawerTrigger(props: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="drawer-trigger" {...props} />
}

function DrawerClose(props: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="drawer-close" {...props} />
}

function DrawerOverlay({ className, ...props }: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="drawer-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-black/20 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0 duration-200",
        className,
      )}
      {...props}
    />
  )
}

const SIDE: Record<Side, string> = {
  top: "inset-x-0 top-0 max-h-[80vh] rounded-b-lg border-b data-open:slide-in-from-top data-closed:slide-out-to-top",
  bottom: "inset-x-0 bottom-0 max-h-[80vh] rounded-t-lg border-t data-open:slide-in-from-bottom data-closed:slide-out-to-bottom",
  left: "inset-y-0 left-0 w-3/4 border-r sm:max-w-sm data-open:slide-in-from-left data-closed:slide-out-to-left",
  right: "inset-y-0 right-0 w-3/4 border-l sm:max-w-sm data-open:slide-in-from-right data-closed:slide-out-to-right",
}

/** `overlay={false}` 就没有遮罩：非模态抽屉（边看边写）用这个 */
function DrawerContent({ side = "right", overlay = true, className, children, ...props }: DialogPrimitive.Popup.Props & { side?: Side; overlay?: boolean }) {
  return (
    <DialogPrimitive.Portal>
      {overlay && <DrawerOverlay />}
      <DialogPrimitive.Popup
        data-slot="drawer-content"
        data-side={side}
        className={cn(
          "fixed z-50 flex flex-col border-border bg-background outline-hidden data-open:animate-in data-closed:animate-out duration-200",
          SIDE[side],
          className,
        )}
        {...props}
      >
        {children}
      </DialogPrimitive.Popup>
    </DialogPrimitive.Portal>
  )
}

function DrawerHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="drawer-header" className={cn("flex flex-col gap-1 p-4", className)} {...props} />
}

function DrawerFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="drawer-footer" className={cn("mt-auto flex flex-col gap-2 p-4", className)} {...props} />
}

function DrawerTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return <DialogPrimitive.Title data-slot="drawer-title" className={cn("text-sm font-semibold text-foreground", className)} {...props} />
}

function DrawerDescription({ className, ...props }: DialogPrimitive.Description.Props) {
  return <DialogPrimitive.Description data-slot="drawer-description" className={cn("text-sm text-muted-foreground", className)} {...props} />
}

export {
  Drawer,
  DrawerTrigger,
  DrawerClose,
  DrawerOverlay,
  DrawerContent,
  DrawerHeader,
  DrawerFooter,
  DrawerTitle,
  DrawerDescription,
}
