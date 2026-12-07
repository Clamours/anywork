# `t3-iroh-tunnel`

Local Expo native module bridging an in-process **Iroh 1.0 QUIC** client forwarder (`ALPN anywork/http-device/1`) onto `127.0.0.1:0` so AnyWork Mobile can dial linked hosts peer-to-peer without VPN / `NEPacketTunnelProvider` / `VpnService` entitlements.

## Graceful Fallback

When `IrohLib` (iOS XCFramework) or `computer.iroh:iroh` (Android JNI AAR) is not yet linked into the dev client binary, the module safely returns `{ available: false, reason: "iroh_ffi_not_linked" }` and `apps/mobile/src/features/cloud/irohTunnel.ts` transparently routes traffic over the hosted Edge Gateway (`<endpointKey>.connect.anywork.im`).

## Rebuilding Native Clients

After updating native bindings or adding the `iroh-ffi` XCFramework / setting `anyworkIrohFfiVersion` in Android Gradle properties, refresh the dev client with:

```bash
vp run mobile:install ios
vp run mobile:install android
```
