import Foundation
import ImageIO
import UniformTypeIdentifiers
import UIKit

/// 图片处理管线。全部在后台执行，绝不占用主线程。
///
/// 之前的做法（`UIImage.resized` + `jpegData` + `base64EncodedString`）整条链都在
/// `@MainActor` 的 ViewModel 里跑：一张 12MP 的手机照片要先**整张解码**进内存，
/// 再经 `UIGraphicsImageRenderer` 重绘，然后 JPEG 编码，最后 base64（再多占 1/3 内存）。
/// 用户的表现就是选完照片界面卡住几百毫秒。
///
/// 现在改用 ImageIO 的缩略图接口：**原图根本不会被整张解码**，直接按目标边长出图。
enum ImagePipeline {

    /// 把相册里拿到的原始 Data 处理成可上传的 base64（JPEG）。
    /// - Note: `kCGImageSourceCreateThumbnailWithTransform: true` 是必须的——
    ///   ImageIO 的缩略图默认**不会**应用 EXIF 方向，竖拍照片会变成横的。
    ///   （旧实现用 UIGraphicsImageRenderer 时是自动摆正的，换实现时这里最容易出事。）
    static func prepareUpload(_ data: Data,
                              maxPixel: Int = 1600,
                              quality: CGFloat = 0.85) async -> String? {
        await Task.detached(priority: .userInitiated) { () -> String? in
            guard let src = CGImageSourceCreateWithData(data as CFData, [
                kCGImageSourceShouldCache: false
            ] as CFDictionary) else { return nil }

            let opts: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceThumbnailMaxPixelSize: maxPixel,
                kCGImageSourceCreateThumbnailWithTransform: true,   // 应用 EXIF 方向
                kCGImageSourceShouldCacheImmediately: true,
            ]
            guard let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) else {
                return nil
            }
            let ui = UIImage(cgImage: cg)
            guard let jpeg = ui.jpegData(compressionQuality: quality) else { return nil }
            return jpeg.base64EncodedString()
        }.value
    }

    /// 按显示尺寸解码，供列表缩略图使用——不要把原图整张解进内存再交给 SwiftUI 缩放。
    static func decode(_ data: Data, maxPixel: Int) async -> UIImage? {
        await Task.detached(priority: .utility) { () -> UIImage? in
            guard let src = CGImageSourceCreateWithData(data as CFData, [
                kCGImageSourceShouldCache: false
            ] as CFDictionary) else { return UIImage(data: data) }
            let opts: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceThumbnailMaxPixelSize: maxPixel,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceShouldCacheImmediately: true,
            ]
            guard let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) else {
                return UIImage(data: data)
            }
            return UIImage(cgImage: cg)
        }.value
    }
}

/// 已解码图片的内存缓存。
///
/// 原来的 `AuthAsyncImage` 没有任何缓存：每次视图出现都要重新下载 + 重新解码，
/// 而它在 `LazyVGrid` 里，滚动时 cell 复用会反复触发。`NSCache` 在内存吃紧时会自动清理。
actor ImageCache {
    static let shared = ImageCache()

    private let cache = NSCache<NSString, UIImage>()
    /// 同一张图并发请求时只下载一次，其余等待同一个 Task。
    private var inFlight: [String: Task<UIImage?, Never>] = [:]

    private init() {
        cache.countLimit = 120
        cache.totalCostLimit = 80 * 1024 * 1024
    }

    func image(path: String, maxPixel: Int) async -> UIImage? {
        let key = "\(path)@\(maxPixel)" as NSString
        if let hit = cache.object(forKey: key) { return hit }
        if let running = inFlight[key as String] { return await running.value }

        let task = Task<UIImage?, Never> {
            guard let data = try? await APIClient.shared.downloadData(path) else { return nil }
            return await ImagePipeline.decode(data, maxPixel: maxPixel)
        }
        inFlight[key as String] = task
        let img = await task.value
        inFlight[key as String] = nil
        if let img {
            let cost = img.cgImage.map { $0.bytesPerRow * $0.height } ?? Int(img.size.width * img.scale * img.size.height * img.scale * 4)
            cache.setObject(img, forKey: key, cost: max(1, cost))
        }
        return img
    }
}
