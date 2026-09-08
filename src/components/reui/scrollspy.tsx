// Adapted from ReUI Scrollspy: https://reui.io/r/base-nova/scrollspy.json
// Local changes: DOM section resolver, container-relative offsets, and listener cleanup.
"use client"

import type { ReactNode, RefObject } from "react"
import { useCallback, useEffect, useRef } from "react"

type ScrollspyProps = {
  children: ReactNode
  targetRef?: RefObject<
    HTMLElement | HTMLDivElement | Document | null | undefined
  >
  onUpdate?: (id: string) => void
  offset?: number
  smooth?: boolean
  className?: string
  dataAttribute?: string
  history?: boolean
  getSectionElement?: (id: string) => HTMLElement | null
}

const findSection = (id: string) => document.getElementById(id)

export function Scrollspy({
  children,
  targetRef,
  onUpdate,
  className,
  offset = 0,
  smooth = true,
  dataAttribute = "scrollspy",
  history = true,
  getSectionElement = findSection,
}: ScrollspyProps) {
  const selfRef = useRef<HTMLDivElement | null>(null)
  const anchorElementsRef = useRef<Element[] | null>(null)
  const prevIdTracker = useRef<string | null>(null)

  // Sets active nav, hash, prevIdTracker, and calls onUpdate
  const setActiveSection = useCallback(
    (sectionId: string | null, force = false) => {
      if (!sectionId) return
      anchorElementsRef.current?.forEach((item) => {
        const id = item.getAttribute(`data-${dataAttribute}-anchor`)
        if (id === sectionId) {
          item.setAttribute("data-active", "true")
          item.setAttribute("aria-current", "location")
        } else {
          item.removeAttribute("data-active")
          item.removeAttribute("aria-current")
        }
      })
      if (prevIdTracker.current !== sectionId) onUpdate?.(sectionId)
      if (history && (force || prevIdTracker.current !== sectionId)) {
        window.history.replaceState({}, "", `#${sectionId}`)
      }
      prevIdTracker.current = sectionId
    },
    [anchorElementsRef, dataAttribute, history, onUpdate]
  )

  const handleScroll = useCallback(() => {
    if (!anchorElementsRef.current || anchorElementsRef.current.length === 0)
      return

    let scrollElement =
      targetRef?.current === document
        ? document.documentElement
        : ((targetRef?.current as HTMLElement) || document.documentElement)

    if (!scrollElement) return

    // Only unwrap a ScrollArea root; nested areas may belong to the navigation.
    const viewport = scrollElement.querySelector(
      '[data-slot="scroll-area-viewport"]'
    )
    if (scrollElement.dataset.slot === "scroll-area" && viewport instanceof HTMLElement) {
      scrollElement = viewport
    }

    const scrollTop =
      scrollElement === document.documentElement
        ? window.scrollY || document.documentElement.scrollTop
        : scrollElement.scrollTop

    // Find the anchor whose section is closest to but not past the top
    let activeIdx = 0
    let minDelta = Infinity

    anchorElementsRef.current.forEach((anchor, idx) => {
      const sectionId = anchor.getAttribute(`data-${dataAttribute}-anchor`)
      const sectionElement = getSectionElement(sectionId!)
      if (!sectionElement) return

      let customOffset = offset
      const dataOffset = anchor.getAttribute(`data-${dataAttribute}-offset`)
      if (dataOffset) customOffset = parseInt(dataOffset, 10)

      const sectionTop = sectionElement.getBoundingClientRect().top -
        (scrollElement === document.documentElement ? 0 : scrollElement.getBoundingClientRect().top + scrollElement.clientTop) + scrollTop
      const delta = Math.abs(sectionTop - customOffset - scrollTop)

      if (
        sectionTop - customOffset <= scrollTop + 1 &&
        delta < minDelta
      ) {
        minDelta = delta
        activeIdx = idx
      }
    })

    // If at bottom, force last anchor
    const scrollHeight = (scrollElement as HTMLElement).scrollHeight
    const clientHeight = (scrollElement as HTMLElement).clientHeight

    if (scrollHeight > clientHeight && scrollTop + clientHeight >= scrollHeight - 2) {
      activeIdx = anchorElementsRef.current.length - 1
    }

    // Set only one anchor active and sync the URL hash
    const activeAnchor = anchorElementsRef.current[activeIdx]
    const sectionId =
      activeAnchor?.getAttribute(`data-${dataAttribute}-anchor`) || null

    setActiveSection(sectionId)
  }, [anchorElementsRef, targetRef, dataAttribute, offset, setActiveSection, getSectionElement])

  const scrollTo = useCallback(
    (anchorElement: HTMLElement) => (event?: Event) => {
      if (event) event.preventDefault()
      const sectionId =
        anchorElement
          .getAttribute(`data-${dataAttribute}-anchor`)
          ?.replace("#", "") || null
      if (!sectionId) return
      const sectionElement = getSectionElement(sectionId)
      if (!sectionElement) return

      let scrollToElement: HTMLElement | Window | null =
        targetRef?.current === document
          ? window
          : ((targetRef?.current as HTMLElement) || document.documentElement)

      if (scrollToElement instanceof HTMLElement) {
        const viewport = scrollToElement.querySelector(
          '[data-slot="scroll-area-viewport"]'
        )
        if (scrollToElement.dataset.slot === "scroll-area" && viewport instanceof HTMLElement) {
          scrollToElement = viewport
        }
      }

      let customOffset = offset
      const dataOffset = anchorElement.getAttribute(
        `data-${dataAttribute}-offset`
      )
      if (dataOffset) {
        customOffset = parseInt(dataOffset, 10)
      }

      const scrollTop = sectionElement.getBoundingClientRect().top - customOffset +
        (scrollToElement instanceof HTMLElement && scrollToElement !== document.documentElement
          ? scrollToElement.scrollTop - scrollToElement.getBoundingClientRect().top - scrollToElement.clientTop
          : window.scrollY)

      if (scrollToElement && "scrollTo" in scrollToElement) {
        scrollToElement.scrollTo({
          top: scrollTop,
          left: 0,
          behavior: smooth && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "smooth" : "auto",
        })
      }
      setActiveSection(sectionId, true)
    },
    [dataAttribute, offset, smooth, targetRef, setActiveSection, getSectionElement]
  )

  // Scroll to the section if the ID is present in the URL hash
  const scrollToHashSection = useCallback(() => {
    if (!history) return
    const hash = CSS.escape(window.location.hash.replace("#", ""))

    if (hash) {
      const targetElement = selfRef.current?.querySelector(
        `[data-${dataAttribute}-anchor="${hash}"]`
      ) as HTMLElement
      if (targetElement) {
        scrollTo(targetElement)()
      }
    }
  }, [dataAttribute, scrollTo, history])

  useEffect(() => {
    // Query elements and store them in the ref, avoiding unnecessary re-renders
    if (selfRef.current) {
      anchorElementsRef.current = Array.from(
        selfRef.current.querySelectorAll(`[data-${dataAttribute}-anchor]`)
      )
    }

    const currentAnchors = anchorElementsRef.current
    const listeners = currentAnchors?.map((item) => {
      const listener = scrollTo(item as HTMLElement)
      item.addEventListener("click", listener)
      return { item, listener }
    })

    const onScroll = (event: Event) => {
      const scrollElement =
        targetRef?.current === document
          ? window
          : ((targetRef?.current as HTMLElement) || document.documentElement)
      if (!scrollElement) return

      if (
        scrollElement === window ||
        (scrollElement instanceof HTMLElement &&
          scrollElement.contains(event.target as Node))
      ) {
        handleScroll()
      }
    }

    // Use window listener with capture to catch scroll events from targetRef even if set later
    window.addEventListener("scroll", onScroll, true)
    window.addEventListener("resize", handleScroll)
    // Opening another reading column reflows the article without resizing the window.
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(handleScroll)
    if (targetRef?.current instanceof HTMLElement) resizeObserver?.observe(targetRef.current)
    const sectionParents = new Set(currentAnchors?.map((anchor) =>
      getSectionElement(anchor.getAttribute(`data-${dataAttribute}-anchor`)!)?.parentElement
    ))
    sectionParents.forEach((parent) => { if (parent) resizeObserver?.observe(parent) })

    // Check if there's a hash in the URL and scroll to the corresponding section
    const initialTimeout = setTimeout(() => {
      scrollToHashSection()
      handleScroll()
    }, 100)

    return () => {
      window.removeEventListener("scroll", onScroll, true)
      window.removeEventListener("resize", handleScroll)
      resizeObserver?.disconnect()
      listeners?.forEach(({ item, listener }) => {
        item.removeEventListener("click", listener)
      })
      clearTimeout(initialTimeout)
    }
  }, [
    targetRef,
    selfRef,
    handleScroll,
    dataAttribute,
    scrollTo,
    scrollToHashSection,
    getSectionElement,
  ])

  return (
    <div data-slot="scrollspy" className={className} ref={selfRef}>
      {children}
    </div>
  )
}
