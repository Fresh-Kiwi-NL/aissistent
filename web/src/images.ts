const KNOWN = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const LARGEST = 3.5 * 1024 * 1024;
const LONGEST = 2000; // pixels; some models refuse more, and none see more

/**
 * Models do not accept very large pictures or the format of an iPhone. Such a picture is made smaller, or
 * turned into a JPEG, before it is sent. Anything that already works is left alone.
 */
export async function fitImage(file: File): Promise<File> {
  if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') return file;
  try {
    const picture = await createImageBitmap(file);
    const scale = Math.min(1, LONGEST / Math.max(picture.width, picture.height));
    if (scale === 1 && KNOWN.includes(file.type) && file.size <= LARGEST) return file;
    const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(picture.width * scale), height: Math.round(picture.height * scale) });
    const pen = canvas.getContext('2d')!;
    pen.fillStyle = '#fff'; // a JPEG has no transparency
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
    return blob ? new File([blob], `${file.name.replace(/\.\w+$/, '')}.jpg`, { type: 'image/jpeg' }) : file;
  } catch {
    return file; // this browser cannot read the format; the assistant can still work with the file
  }
}
