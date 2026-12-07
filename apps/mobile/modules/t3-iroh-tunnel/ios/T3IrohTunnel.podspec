Pod::Spec.new do |s|
  s.name = 'T3IrohTunnel'
  s.version = '1.0.0'
  s.summary = 'Optional in-process Iroh QUIC dialer for direct P2P AnyWork Connect.'
  s.description = 'Exposes a loopback TCP-to-Iroh-QUIC forwarder (ALPN anywork/http-device/1) without requiring VPN or NEPacketTunnelProvider entitlements. Gracefully reports unavailable when IrohLib is not linked.'
  s.author = 'AnyWork'
  s.homepage = 'https://anywork.im'
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end
