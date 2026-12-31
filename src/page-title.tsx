import type { Child } from 'hono/jsx'

// Two layers, so that the highlight behind one line never covers the letters of the line above.
export function PageTitle({ children }: { children: Child }) {
  return (
    <h1 class="forge-title">
      <span>
        <span>{children}</span>
      </span>
    </h1>
  )
}
