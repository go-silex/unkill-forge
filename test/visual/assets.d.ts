declare module '*.jpg?inline' {
  const dataUrl: string
  export default dataUrl
}

declare module '*.html?raw' {
  const html: string
  export default html
}

declare module '*.css?raw' {
  const css: string
  export default css
}

declare module '*.md?raw' {
  const content: string
  export default content
}
