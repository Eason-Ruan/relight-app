import Foundation
import UIKit

@MainActor enum PhotoExportSharing {
    static func share(uri: String) async throws -> [String: Any] {
        guard let url = URL(string: uri), url.isFileURL, FileManager.default.fileExists(atPath: url.path) else {
            throw RelightError(code: "EXPORT_FILE_UNAVAILABLE", message: "The export file is unavailable. Please export again.")
        }
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        guard var presenter = windows.first(where: \.isKeyWindow)?.rootViewController else {
            throw RelightError(code: "SHARE_UNAVAILABLE", message: "The system share sheet is unavailable.")
        }
        while let presented = presenter.presentedViewController { presenter = presented }
        return await withCheckedContinuation { continuation in
            let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = presenter.view
            sheet.popoverPresentationController?.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1)
            sheet.completionWithItemsHandler = { activity, completed, _, error in
                continuation.resume(returning: ["completed": completed, "activity": activity?.rawValue ?? "", "error": error?.localizedDescription ?? ""])
            }
            presenter.present(sheet, animated: true)
        }
    }
}
