import AppKit

let size = 1024
let output = CommandLine.arguments[1]
let bitmap = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: size,
    pixelsHigh: size,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
let ink = NSColor(srgbRed: 0.149, green: 0.192, blue: 0.161, alpha: 1)
let gold = NSColor(srgbRed: 0.949, green: 0.737, blue: 0.400, alpha: 1)
ink.setFill()
NSBezierPath(rect: NSRect(x: 0, y: 0, width: size, height: size)).fill()

gold.withAlphaComponent(0.12).setFill()
NSBezierPath(ovalIn: NSRect(x: 400, y: 350, width: 620, height: 620)).fill()
gold.setFill()
NSBezierPath(ovalIn: NSRect(x: 292, y: 292, width: 440, height: 440)).fill()
ink.setFill()
NSBezierPath(ovalIn: NSRect(x: 392, y: 392, width: 240, height: 240)).fill()

gold.setFill()
for rect in [
    NSRect(x: 492, y: 760, width: 40, height: 100),
    NSRect(x: 492, y: 164, width: 40, height: 100),
    NSRect(x: 164, y: 492, width: 100, height: 40),
    NSRect(x: 760, y: 492, width: 100, height: 40),
] {
    NSBezierPath(roundedRect: rect, xRadius: 20, yRadius: 20).fill()
}
NSGraphicsContext.restoreGraphicsState()
try bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: output))
