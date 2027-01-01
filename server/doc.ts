// The documents of a plan, by their path in its folder: the Markdown files there, in tickets/ and in research/.
export const isDoc = (path: string) => /^(?:(?:tickets|research)\/)?[^/]+\.md$/.test(path);
