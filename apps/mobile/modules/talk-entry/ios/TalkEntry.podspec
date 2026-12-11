# The system buttons that call an agent (docs/adr/doug-0126-talk-from-the-button.md): a local Expo module.
Pod::Spec.new do |s|
  s.name           = 'TalkEntry'
  s.version        = '1.0.0'
  s.summary        = 'Talk to an agent from the system buttons of the phone.'
  s.description    = s.summary
  s.license        = 'AGPL-3.0-only'
  s.author         = 'TALOS'
  s.homepage       = 'https://talos.app'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/TALOSAPP/talos.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
