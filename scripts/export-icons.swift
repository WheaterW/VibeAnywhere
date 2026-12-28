// Run from the project root on macOS: swift scripts/export-icons.swift
// Android uses the same paths in res/drawable/ic_va.xml with a separate adaptive inset.
import AppKit
import ImageIO

let files = FileManager.default
let source = CommandLine.arguments.dropFirst().first ?? "assets/VibeAnywhere.svg"

func png(_ image: CGImage) -> Data {
    let data = NSMutableData()
    let output = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil)!
    CGImageDestinationAddImage(output, image, nil)
    precondition(CGImageDestinationFinalize(output))
    return data as Data
}

let artwork: CGImage
if source.hasSuffix(".svg") {
    guard let image = NSImage(contentsOfFile: source) else { fatalError("Cannot read \(source)") }
    // iOS supplies its own mask and requires a fully opaque RGB image.
    let context = CGContext(data: nil, width: 1024, height: 1024, bitsPerComponent: 8,
                            bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
    image.draw(in: NSRect(x: 0, y: 0, width: 1024, height: 1024))
    NSGraphicsContext.restoreGraphicsState()
    artwork = context.makeImage()!
    let master = URL(fileURLWithPath: "ios/App/Assets.xcassets/AppIcon.appiconset/Anywhere.png")
    try png(artwork).write(to: master, options: .atomic)
} else {
    guard let input = CGImageSourceCreateWithURL(URL(fileURLWithPath: source) as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(input, 0, nil),
          image.width == 1024, image.height == 1024 else {
        fatalError("Expected a 1024 × 1024 app icon at \(source)")
    }
    artwork = image
}

// Keep the lettering, colors and gradient together. Only the platform mask and inset differ.
func icon(_ pixels: Int, mac: Bool = false) -> Data {
    let context = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8,
                            bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    let size = CGFloat(pixels)
    let inset = mac ? (size * 100 / 1024).rounded() : 0
    let rect = CGRect(x: inset, y: inset, width: size - 2 * inset, height: size - 2 * inset)
    let radius = rect.width * 0.225
    let mask = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
    if mac {
        context.saveGState()
        context.setShadow(offset: CGSize(width: 0, height: -size * 0.012), blur: size * 0.025,
                          color: CGColor(gray: 0, alpha: 0.24))
        context.addPath(mask)
        context.fillPath()
        context.restoreGState()
    }
    context.addPath(mask)
    context.clip()
    context.interpolationQuality = .high
    context.draw(artwork, in: rect)
    return png(context.makeImage()!)
}

let scratch = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
let iconset = scratch.appendingPathComponent("VibeAnywhere.iconset")
try files.createDirectory(at: iconset, withIntermediateDirectories: true)
defer { try? files.removeItem(at: scratch) }
for points in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let name = "icon_\(points)x\(points)\(scale == 2 ? "@2x" : "").png"
        try icon(points * scale, mac: true).write(to: iconset.appendingPathComponent(name))
    }
}
let tool = Process()
tool.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
let icns = scratch.appendingPathComponent("VibeAnywhere.icns")
tool.arguments = ["-c", "icns", iconset.path, "-o", icns.path]
try tool.run()
tool.waitUntilExit()
if tool.terminationStatus != 0 {
    try files.removeItem(at: scratch)
    exit(tool.terminationStatus)
}
try Data(contentsOf: icns).write(to: URL(fileURLWithPath: "mac/Resources/VibeAnywhere.icns"), options: .atomic)

// An ICO directory followed by PNG frames. The 256 px frame also serves as the in-app mark.
let sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
var directory = Data([0, 0, 1, 0, UInt8(sizes.count), 0])
var frames = Data()
func littleEndian(_ value: Int) -> Data {
    withUnsafeBytes(of: UInt32(value).littleEndian) { Data($0) }
}
for size in sizes {
    let frame = icon(size)
    let dimension = UInt8(truncatingIfNeeded: size)
    directory.append(contentsOf: [dimension, dimension, 0, 0, 1, 0, 32, 0])
    directory.append(littleEndian(frame.count))
    directory.append(littleEndian(6 + 16 * sizes.count + frames.count))
    frames.append(frame)
    if size == 256 {
        try frame.write(to: URL(fileURLWithPath: "web/static/va.png"), options: .atomic)
        if files.fileExists(atPath: "ios/App") {
            try frame.write(to: URL(fileURLWithPath: "ios/App/VAMark.png"), options: .atomic)
        }
    }
}
try (directory + frames).write(to: URL(fileURLWithPath: "windows/VibeAnywhere.ico"), options: .atomic)
