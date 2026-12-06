import AppKit
import CoreGraphics

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: draw-icon <outputAppIconPng> [outputFaviconPng]\n", stderr)
    exit(2)
}

let outputPath = CommandLine.arguments[1]
let faviconPath = CommandLine.arguments.count >= 3 ? CommandLine.arguments[2] : nil

func rgba(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1.0) -> CGColor {
    CGColor(colorSpace: CGColorSpaceCreateDeviceRGB(), components: [r, g, b, a])!
}

func fillLinear(_ cg: CGContext, _ start: CGPoint, _ end: CGPoint, _ colors: [CGColor], _ locs: [CGFloat]) {
    let grad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors as CFArray, locations: locs)!
    cg.drawLinearGradient(grad, start: start, end: end, options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
}

func fillRadial(_ cg: CGContext, _ center: CGPoint, _ radius: CGFloat, _ colors: [CGColor], _ locs: [CGFloat]) {
    let grad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors as CFArray, locations: locs)!
    cg.drawRadialGradient(grad, startCenter: center, startRadius: 0, endCenter: center, endRadius: radius,
                          options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
}

func renderClefIcon(canvasPixels: Int, inset: CGFloat, cornerRadius: CGFloat, drawShadow: Bool) throws -> Data {
    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: canvasPixels,
        pixelsHigh: canvasPixels,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    ) else {
        throw NSError(domain: "ClefIcon", code: 1)
    }
    rep.size = NSSize(width: canvasPixels, height: canvasPixels)

    NSGraphicsContext.saveGraphicsState()
    guard let nsCtx = NSGraphicsContext(bitmapImageRep: rep) else {
        NSGraphicsContext.restoreGraphicsState()
        throw NSError(domain: "ClefIcon", code: 2)
    }
    NSGraphicsContext.current = nsCtx
    let cg = nsCtx.cgContext
    cg.setAllowsAntialiasing(true)
    cg.setShouldAntialias(true)
    cg.interpolationQuality = .high

    let side = CGFloat(canvasPixels)
    let rect = CGRect(x: inset, y: inset, width: side - inset * 2, height: side - inset * 2)
    let s = rect.width / 824.0
    let squircle = CGPath(roundedRect: rect, cornerWidth: cornerRadius, cornerHeight: cornerRadius, transform: nil)

    if drawShadow {
        cg.saveGState()
        cg.setShadow(offset: CGSize(width: 0, height: -14 * s), blur: 26 * s, color: rgba(0, 0, 0, 0.34))
        cg.addPath(squircle)
        cg.setFillColor(rgba(0.05, 0.07, 0.12, 1))
        cg.fillPath()
        cg.restoreGState()
    }

    cg.saveGState()
    cg.addPath(squircle)
    cg.clip()

    let cx = rect.midX, cy = rect.midY
    // Midnight indigo-to-obsidian studio background
    fillLinear(cg, CGPoint(x: rect.minX, y: rect.maxY), CGPoint(x: rect.maxX, y: rect.minY),
               [rgba(0.09, 0.11, 0.25, 1), rgba(0.035, 0.045, 0.10, 1)], [0, 1])
    fillRadial(cg, CGPoint(x: cx - 30 * s, y: cy + 50 * s), 480 * s,
               [rgba(0.28, 0.50, 1.0, 0.30), rgba(0.12, 0.82, 0.98, 0.10), rgba(0, 0, 0, 0)], [0, 0.50, 1])

    // Recessed terminal inner frame bezel
    let frame = rect.insetBy(dx: 76 * s, dy: 76 * s)
    let framePath = CGPath(roundedRect: frame, cornerWidth: 118 * s, cornerHeight: 118 * s, transform: nil)
    cg.saveGState()
    cg.addPath(framePath)
    cg.setFillColor(rgba(0.025, 0.035, 0.08, 0.58))
    cg.fillPath()
    cg.addPath(framePath)
    cg.setLineWidth(max(1.0, 3.0 * s))
    cg.setStrokeColor(rgba(0.75, 0.88, 1.0, 0.16))
    cg.strokePath()
    cg.restoreGState()

    // 3 multi-agent routing branches emerging from CLI chevron apex
    let apex = CGPoint(x: cx - 32 * s, y: cy)
    let targets: [(CGPoint, CGColor, CGColor)] = [
        (CGPoint(x: cx + 204 * s, y: cy + 144 * s), rgba(0.22, 0.86, 1.0, 1), rgba(0.22, 0.58, 1.0, 1)),
        (CGPoint(x: cx + 220 * s, y: cy),           rgba(0.98, 0.99, 1.0, 1), rgba(0.68, 0.86, 1.0, 1)),
        (CGPoint(x: cx + 204 * s, y: cy - 144 * s), rgba(0.60, 0.48, 1.0, 1), rgba(0.32, 0.72, 1.0, 1)),
    ]
    for (pt, c1, c2) in targets {
        cg.saveGState()
        let curve = CGMutablePath()
        curve.move(to: apex)
        curve.addCurve(to: pt,
                       control1: CGPoint(x: cx + 68 * s, y: cy),
                       control2: CGPoint(x: cx + 88 * s, y: pt.y))
        let stroked = curve.copy(strokingWithWidth: 26 * s, lineCap: .round, lineJoin: .round, miterLimit: 10)
        cg.setShadow(offset: .zero, blur: 14 * s, color: c1)
        cg.addPath(stroked)
        cg.clip()
        fillLinear(cg, apex, pt, [c2, c1], [0, 1])
        cg.restoreGState()

        cg.saveGState()
        cg.setShadow(offset: .zero, blur: 18 * s, color: c1)
        cg.setFillColor(rgba(1, 1, 1, 1))
        cg.fillEllipse(in: CGRect(x: pt.x - 32 * s, y: pt.y - 32 * s, width: 64 * s, height: 64 * s))
        cg.setFillColor(c1)
        cg.fillEllipse(in: CGRect(x: pt.x - 15 * s, y: pt.y - 15 * s, width: 30 * s, height: 30 * s))
        cg.restoreGState()
    }

    // Luminous CLI chevron `>` on top for seamless junction
    cg.saveGState()
    cg.setShadow(offset: CGSize(width: 0, height: -8 * s), blur: 24 * s, color: rgba(0.18, 0.70, 1.0, 0.45))
    let chevron = CGMutablePath()
    chevron.move(to: CGPoint(x: cx - 196 * s, y: cy + 140 * s))
    chevron.addLine(to: apex)
    chevron.addLine(to: CGPoint(x: cx - 196 * s, y: cy - 140 * s))
    let strokedChev = chevron.copy(strokingWithWidth: 54 * s, lineCap: .round, lineJoin: .round, miterLimit: 10)
    cg.addPath(strokedChev)
    cg.clip()
    fillLinear(cg, CGPoint(x: cx - 210 * s, y: cy + 150 * s), CGPoint(x: cx - 20 * s, y: cy - 150 * s),
               [rgba(1, 1, 1, 1), rgba(0.76, 0.90, 1.0, 1)], [0, 1])
    cg.restoreGState()

    // Subtle glass top-light rim
    let rimInset = max(1.0, 2.0 * s)
    let rimRect = rect.insetBy(dx: rimInset, dy: rimInset)
    let rim = CGPath(roundedRect: rimRect, cornerWidth: max(1, cornerRadius - rimInset), cornerHeight: max(1, cornerRadius - rimInset), transform: nil)
    cg.addPath(rim)
    cg.setLineWidth(max(1.2, 3.0 * s))
    cg.setStrokeColor(rgba(1, 1, 1, 0.16))
    cg.strokePath()

    cg.restoreGState()
    NSGraphicsContext.restoreGraphicsState()
    guard let data = rep.representation(using: .png, properties: [:]) else {
        throw NSError(domain: "ClefIcon", code: 3)
    }
    return data
}

// Apple macOS HIG 1024x1024 app icon (824x824 rounded square, 100px inset, 185px radius)
let appIconData = try renderClefIcon(canvasPixels: 1024, inset: 100, cornerRadius: 185, drawShadow: true)
try appIconData.write(to: URL(fileURLWithPath: outputPath))

// Optional 128x128 full-bleed favicon for browser tabs & in-app sidebar logo
if let faviconPath = faviconPath {
    let faviconData = try renderClefIcon(canvasPixels: 128, inset: 2, cornerRadius: 28, drawShadow: false)
    try faviconData.write(to: URL(fileURLWithPath: faviconPath))
}
