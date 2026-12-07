import ExpoModulesCore
import Foundation

#if canImport(IrohLib)
import IrohLib
#endif

private let irohDeviceAlpn = "anywork/http-device/1"
private let endpointIdHexRegex = try? NSRegularExpression(pattern: "^[0-9a-fA-F]{64}$")

private func isValidEndpointId(_ value: String) -> Bool {
  let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
  guard let regex = endpointIdHexRegex else { return false }
  let range = NSRange(location: 0, length: trimmed.utf16.count)
  return regex.firstMatch(in: trimmed, options: [], range: range) != nil
}

/// Optional Expo native module providing an in-process loopback forwarder over Iroh 1.0 QUIC
/// (`ALPN anywork/http-device/1`). Does not require VPN / `NEPacketTunnelProvider` entitlements.
/// When `IrohLib` (`iroh-ffi` XCFramework) is not linked into the current dev client, every method
/// reports unavailability cleanly so JS falls back to the hosted Edge Gateway.
public final class T3IrohTunnelModule: Module {
  public func definition() -> ModuleDefinition {
    Name("T3IrohTunnel")

    Constant("alpn") {
      irohDeviceAlpn
    }

    Function("isNativeEngineLinked") { () -> Bool in
      #if canImport(IrohLib)
      return true
      #else
      return false
      #endif
    }

    AsyncFunction("getStatus") { () -> [String: Any?] in
      #if canImport(IrohLib)
      return [
        "available": false,
        "running": false,
        "endpointId": nil,
        "reason": "iroh_runtime_not_started",
      ]
      #else
      return [
        "available": false,
        "running": false,
        "endpointId": nil,
        "reason": "iroh_ffi_not_linked",
      ]
      #endif
    }

    AsyncFunction("start") { (_ options: [String: Any]?) -> [String: Any?] in
      return [
        "available": false,
        "running": false,
        "endpointId": nil,
        "reason": "iroh_ffi_not_linked",
      ]
    }

    AsyncFunction("stop") { () -> Void in
      // No-op when native Iroh engine is not active.
    }

    AsyncFunction("ensureForward") { (input: [String: Any]) throws -> [String: Any] in
      guard let rawEndpointId = input["endpointId"] as? String, isValidEndpointId(rawEndpointId) else {
        throw Exception(name: "INVALID_ENDPOINT_ID", description: "Expected a 64-character hex Iroh EndpointId.")
      }
      throw Exception(
        name: "IROH_UNAVAILABLE",
        description: "IrohLib native engine is not linked in this iOS build; use the Edge Gateway fallback."
      )
    }

    AsyncFunction("removeForward") { (endpointId: String) -> Void in
      guard isValidEndpointId(endpointId) else { return }
    }

    AsyncFunction("notifyNetworkChange") { () -> Void in
      // Triggers Iroh `endpoint.networkChange()` once `IrohLib` is linked and started.
    }
  }
}
