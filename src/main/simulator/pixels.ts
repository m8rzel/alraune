/** Picture (4 bytes per pixel) of a turned screen → natural position. turns: quarters counter-clockwise the device is turned. */
export function turnedBack(src: Buffer, { width, height }: { width: number; height: number }, turns: number): { data: Buffer; width: number; height: number } {
  const from = new Uint32Array(src.buffer.slice(src.byteOffset, src.byteOffset + width * height * 4))
  const to = new Uint32Array(from.length)
  const flat = turns % 2 === 1
  const w = flat ? height : width
  const h = flat ? width : height
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [nx, ny] = turns === 1 ? [w - 1 - y, x] : turns === 2 ? [w - 1 - x, h - 1 - y] : turns === 3 ? [y, h - 1 - x] : [x, y]
      to[ny * w + nx] = from[y * width + x]
    }
  return { data: Buffer.from(to.buffer), width: w, height: h }
}
