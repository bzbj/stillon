import type { MouseEvent } from "react"

const id = "workspace-expression"
const easing = "ease-in-out"

export function playWorkspaceExpression(event: MouseEvent<HTMLButtonElement>) {
  const pointer = event.nativeEvent as PointerEvent
  if (!event.detail || (pointer.pointerType && pointer.pointerType !== "mouse") ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches) return

  for (const eyes of event.currentTarget.querySelectorAll<SVGPathElement>("[data-avatar-eyes]")) {
    const face = eyes.ownerSVGElement!
    const companion = !!eyes.closest('[data-stillon-part="workspace-avatar-companion"]')
    for (const element of [face, eyes]) {
      for (const animation of element.getAnimations()) {
        if (animation.id === id) animation.cancel()
      }
    }

    // One quiet rise and return. The companion sits to the lower left.
    const duration = 1120
    const delay = companion ? 145 : 0
    const tilt = companion ? 1 : -1
    face.animate([
      { transform: "none", easing },
      { transform: `translateY(-3px) rotate(${tilt}deg)`, easing },
      { transform: "none" },
    ], { id, duration, delay })

    // Like the homepage mark, keep the strokes intact and blink in place.
    const glance = companion ? "translate(2px, 0px)" : "translate(-3px, 1px)"
    const blink = companion ? .49 : .34
    const gaze = (offset: number, position: string, height = 1) => ({
      offset, easing, transformBox: "fill-box", transformOrigin: "center",
      transform: `${position} scaleY(${height})`,
    })
    const rest = "translate(0px, 0px)"
    eyes.animate([
      gaze(0, rest), gaze(blink - .085, glance), gaze(blink, glance, .12),
      gaze(blink + .085, glance), gaze(.66, glance), gaze(1, rest),
    ], { id, duration, delay })
  }
}
