package expo.modules.t3irohtunnel

import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val IROH_DEVICE_ALPN = "anywork/http-device/1"
private val ENDPOINT_ID_REGEX = Regex("^[0-9a-fA-F]{64}$")

/**
 * Optional Expo native module providing an in-process loopback forwarder over Iroh 1.0 QUIC
 * (`ALPN anywork/http-device/1`) without requiring Android `VpnService`.
 * Reports unavailable cleanly until the `computer.iroh:iroh` JNI artifact is bundled.
 */
class T3IrohTunnelModule : Module() {
  private fun isIrohClassPresent(): Boolean =
    try {
      Class.forName("computer.iroh.Iroh")
      true
    } catch (_: ClassNotFoundException) {
      false
    }

  private fun isValidEndpointId(value: String?): Boolean =
    value != null && ENDPOINT_ID_REGEX.matches(value.trim())

  override fun definition() = ModuleDefinition {
    Name("T3IrohTunnel")

    Constants(
      "alpn" to IROH_DEVICE_ALPN,
    )

    Function("isNativeEngineLinked") {
      isIrohClassPresent()
    }

    AsyncFunction("getStatus") {
      mapOf(
        "available" to false,
        "running" to false,
        "endpointId" to null,
        "reason" to if (isIrohClassPresent()) "iroh_runtime_not_started" else "iroh_ffi_not_linked",
      )
    }

    AsyncFunction("start") { _: Map<String, Any?>? ->
      mapOf(
        "available" to false,
        "running" to false,
        "endpointId" to null,
        "reason" to if (isIrohClassPresent()) "iroh_runtime_not_started" else "iroh_ffi_not_linked",
      )
    }

    AsyncFunction("stop") {
      // No-op when native Iroh engine is not active.
    }

    AsyncFunction("ensureForward") { input: Map<String, Any?> ->
      val endpointId = input["endpointId"] as? String
      if (!isValidEndpointId(endpointId)) {
        throw CodedException(
          "INVALID_ENDPOINT_ID",
          "Expected a 64-character hex Iroh EndpointId.",
          null,
        )
      }
      throw CodedException(
        "IROH_UNAVAILABLE",
        "Iroh JNI engine is not linked in this Android build; use the Edge Gateway fallback.",
        null,
      )
    }

    AsyncFunction("removeForward") { endpointId: String ->
      if (!isValidEndpointId(endpointId)) return@AsyncFunction
    }

    AsyncFunction("notifyNetworkChange") {
      // Triggers Iroh network-change rebind once the JNI runtime is active.
    }
  }
}
