// swift-tools-version: 6.1
import PackageDescription

let package = Package(
    name: "AnywhereCore",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "AnywhereCore", targets: ["AnywhereCore"])],
    dependencies: [
        .package(url: "https://github.com/apple/swift-nio-ssh.git", exact: "0.15.5"),
        .package(url: "https://github.com/apple/swift-nio.git", from: "2.81.0")
    ],
    targets: [
        .target(name: "AnywhereCore", dependencies: [
            .product(name: "NIOSSH", package: "swift-nio-ssh"),
            .product(name: "NIOCore", package: "swift-nio"),
            .product(name: "NIOPosix", package: "swift-nio")
        ]),
        .testTarget(name: "AnywhereCoreTests", dependencies: [
            "AnywhereCore",
            .product(name: "NIOSSH", package: "swift-nio-ssh"),
            .product(name: "NIOCore", package: "swift-nio"),
            .product(name: "NIOPosix", package: "swift-nio")
        ])
    ],
    swiftLanguageModes: [.v5]
)
