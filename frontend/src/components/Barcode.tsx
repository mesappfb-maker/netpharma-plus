import { code128Modules, isEncodableCode128 } from '../lib/code128'

/** Code-barres Code 128 en SVG pur : net à l'écran comme à l'impression. */
export function BarcodeSvg({
  value,
  height = 36,
  moduleWidth = 1.6,
  showText = true,
}: {
  value: string
  height?: number
  moduleWidth?: number
  showText?: boolean
}) {
  const text = value.trim()
  if (!isEncodableCode128(text)) {
    return <p className="font-mono text-[9px] text-rose-600">Code-barres non encodable : {text || 'vide'}</p>
  }
  const modules = code128Modules(text)
  const width = modules.length * moduleWidth
  const bars: { x: number; w: number }[] = []
  let start = -1
  for (let i = 0; i <= modules.length; i += 1) {
    const bit = i < modules.length ? modules[i] : '0'
    if (bit === '1' && start < 0) start = i
    if (bit !== '1' && start >= 0) {
      bars.push({ x: start * moduleWidth, w: (i - start) * moduleWidth })
      start = -1
    }
  }
  const totalHeight = height + (showText ? 11 : 0)
  return (
    <svg
      viewBox={`0 0 ${width} ${totalHeight}`}
      width={width}
      height={totalHeight}
      role="img"
      aria-label={`Code-barres ${text}`}
      className="mx-auto block max-w-full"
    >
      {bars.map((bar, index) => (
        <rect key={index} x={bar.x} y={0} width={bar.w} height={height} fill="#0f172a" />
      ))}
      {showText && (
        <text
          x={width / 2}
          y={height + 10}
          textAnchor="middle"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
          fontSize={9}
          fill="#0f172a"
        >
          {text}
        </text>
      )}
    </svg>
  )
}
