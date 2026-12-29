// Keep original files in this window. Only a matching clipboard marker can restore them.
let copied: { token: string; files: File[] } | undefined;

export async function copyWithImages(text: string, images: { src: string; name: string }[]) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") throw new Error("Clipboard unavailable");
  const token = crypto.randomUUID();
  const files = Promise.all(images.map(async ({ src, name }) => {
    const response = await fetch(src);
    if (!response.ok) throw new Error("Attachment unavailable");
    const blob = await response.blob();
    if (!blob.type.startsWith("image/")) throw new Error("Invalid image");
    return new File([blob], name, { type: blob.type });
  }));
  const html = document.createElement("div");
  html.id = `mutis-images-${token}`;
  html.textContent = text;
  const markup = files.then(() => new Blob([html.outerHTML], { type: "text/html" }));
  const item = new ClipboardItem({
    "text/plain": new Blob([text], { type: "text/plain" }),
    "text/html": markup,
  });
  const [ready] = await Promise.all([files, markup, navigator.clipboard.write([item])]);
  copied = { token, files: ready };
}

export function pastedImages(data: DataTransfer) {
  return copied && data.getData("text/html").includes(`mutis-images-${copied.token}`)
    ? copied.files : undefined;
}
