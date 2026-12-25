import MarkdownIt from 'markdown-it'

// Reports come from language models: raw HTML stays text (html: false), so nothing in them can run or restyle the app.
// No images: they would load by themselves, and in the packaged app "//host/x.png" resolves to file://host (a UNC path
// on Windows). No links: the model read headlines and other foreign text, so one could be anyone's.
const plain = new MarkdownIt({ html: false, breaks: true }).disable(['image', 'link', 'autolink', 'reference'])
export const renderReport = (text: string): string => plain.render(text)
