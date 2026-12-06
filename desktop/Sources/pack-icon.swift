import Foundation

// ICNS accepts PNG chunks directly. This also works when iconutil's encoder service is unavailable.
let source = URL(fileURLWithPath: CommandLine.arguments[1])
let destination = URL(fileURLWithPath: CommandLine.arguments[2])
let entries = [
    ("icp4", "icon_16x16.png"), ("icp5", "icon_32x32.png"), ("icp6", "icon_32x32@2x.png"),
    ("ic07", "icon_128x128.png"), ("ic08", "icon_256x256.png"), ("ic09", "icon_512x512.png"),
    ("ic10", "icon_512x512@2x.png"), ("ic11", "icon_16x16@2x.png"),
    ("ic12", "icon_32x32@2x.png"), ("ic13", "icon_128x128@2x.png"), ("ic14", "icon_256x256@2x.png")
]
func length(_ number: Int) -> Data {
    var value = UInt32(number).bigEndian
    return withUnsafeBytes(of: &value) { Data($0) }
}
var chunks = Data()
for (type, file) in entries {
    let png = try Data(contentsOf: source.appendingPathComponent(file))
    chunks.append(Data(type.utf8))
    chunks.append(length(png.count + 8))
    chunks.append(png)
}
var icon = Data("icns".utf8)
icon.append(length(chunks.count + 8))
icon.append(chunks)
try icon.write(to: destination, options: .atomic)
