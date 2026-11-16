require 'cocoapods'
require 'digest'
require 'json'
require 'pathname'

# Expo 58's local prebuilt Core podspec embeds the checkout root in its tarball
# source and extraction command. CocoaPods hashes that generated JSON literally.
# Verify every portable byte instead of weakening checksum checks for other pods.
module RelightPods
  EXPO_CORE_PORTABLE_SHA256 = '5ded3065f88ff68e47fc6c42fdd70dba6600bfa64b8fdb6a7f0173d31e31f114'.freeze

  def self.portable_expo_json(raw, root)
    roots = [File.expand_path(root), File.realpath(root)].uniq
    prefix = roots.map { |path| path + '/' }.find { |path| raw.include?(path) }
    raise 'ExpoModulesCore podspec does not contain this checkout root.' unless prefix
    raise 'ExpoModulesCore checkout-path layout changed; review its generated podspec.' unless raw.scan(prefix).length == 2
    raw.gsub(prefix, '${PROJECT_ROOT}/')
  end

  def self.verify_portable_spec!(raw, root)
    normalized = portable_expo_json(raw, root)
    unless Digest::SHA256.hexdigest(normalized) == EXPO_CORE_PORTABLE_SHA256
      raise 'ExpoModulesCore portable podspec changed; review the pinned SDK and update its integrity hash deliberately.'
    end
  end

  def self.verify_lock_change!(before, after)
    expected = Marshal.load(Marshal.dump(before))
    old_checksums = expected.fetch('SPEC CHECKSUMS')
    new_checksums = after.fetch('SPEC CHECKSUMS')
    unless [old_checksums['ExpoModulesCore'], new_checksums['ExpoModulesCore']].all? { |value| value.is_a?(String) && value.match?(/\A[0-9a-f]{40}\z/) }
      raise 'ExpoModulesCore must retain a valid locked podspec checksum.'
    end
    old_checksums['ExpoModulesCore'] = new_checksums['ExpoModulesCore']
    return if expected == after
    changed = (expected.keys | after.keys).select { |key| expected[key] != after[key] }
    raise "Unexpected Podfile.lock changes (#{changed.join(', ')}). Review dependency updates separately."
  end

  # CocoaPods records a local Expo source either as a podspec file or as its directory.
  # Keep the original source string for matching DEPENDENCIES; resolve only the spec itself.
  def self.local_spec_source!(sources, name)
    descriptor = sources.fetch(name)
    case descriptor.keys
    when [:podspec]
      spec = descriptor.fetch(:podspec)
      [spec, spec]
    when [:path]
      directory = descriptor.fetch(:path)
      [directory, File.join(directory, "#{name}.podspec")]
    else
      raise "Unexpected #{name} local source descriptor."
    end
  end

  # Explicit Milestone II dependency update, not a blanket lockfile-update option.
  # All pre-existing pods still pass the original full comparison.
  def self.verify_storage_lock_change!(before, after, pins_file: 'local-storage-pods.json')
    pins = JSON.parse(File.read(File.join(__dir__, pins_file)))
    normalized = Marshal.load(Marshal.dump(after))
    pins.each do |name, pin|
      next if before.fetch('SPEC CHECKSUMS').key?(name)
      entry = { "#{name} (#{pin.fetch('version')})" => ['ExpoModulesCore'] }
      raise "Missing or unexpected #{name} dependency/version." unless normalized.fetch('PODS').include?(entry)
      normalized['PODS'].delete(entry)
      source, spec = local_spec_source!(normalized.fetch('EXTERNAL SOURCES'), name)
      expected_suffix = "/node_modules/#{pin.fetch('package')}/ios/#{name}.podspec"
      raise "Unexpected #{name} pod source." unless spec.end_with?(expected_suffix)
      dependency = "#{name} (from `#{source}`)"
      raise "Unexpected #{name} dependency entry." unless normalized.fetch('DEPENDENCIES').delete(dependency)
      normalized['EXTERNAL SOURCES'].delete(name)
      checksum = normalized.fetch('SPEC CHECKSUMS').delete(name)
      raise "Invalid #{name} checksum." unless checksum.is_a?(String) && checksum.match?(/\A[0-9a-f]{40}\z/)
    end
    verify_lock_change!(before, normalized)
  end

  def self.verify_storage_specs!(root, after, pins_file: 'local-storage-pods.json')
    pins = JSON.parse(File.read(File.join(__dir__, pins_file)))
    pins.each do |name, pin|
      expected = root.join('node_modules', pin.fetch('package'), 'ios', "#{name}.podspec").realpath
      _, source = local_spec_source!(after.fetch('EXTERNAL SOURCES'), name)
      actual = root.join('ios', source).realpath
      raise "Unexpected #{name} installed source." unless expected == actual
      raise "#{name} source integrity changed." unless Digest::SHA256.file(expected).hexdigest == pin.fetch('sha256')
      raw = root.join('ios/Pods/Local Podspecs', "#{name}.podspec.json").read
      spec = JSON.parse(raw)
      raise "#{name} installed version changed." unless spec.fetch('name') == name && spec.fetch('version') == pin.fetch('version')
      raise "#{name} installed checksum mismatch." unless after.fetch('SPEC CHECKSUMS').fetch(name) == Digest::SHA1.hexdigest(raw)
    end
  end

  def self.install!(root, allow_storage_additions: false, allow_cloud_additions: false)
    root = Pathname(root).realpath
    lock_path = root.join('ios/Podfile.lock')
    raise 'The checked-in ios/Podfile.lock is required.' unless lock_path.file?
    before = Pod::Lockfile.from_file(lock_path).to_hash
    Dir.chdir(root) do
      success = system(Gem.ruby, Gem.bin_path('cocoapods', 'pod'), 'install', '--project-directory=ios')
      raise 'CocoaPods installation failed.' unless success
    end
    spec_path = root.join('ios/Pods/Local Podspecs/ExpoModulesCore.podspec.json')
    raw = spec_path.read
    verify_portable_spec!(raw, root)
    after = Pod::Lockfile.from_file(lock_path).to_hash
    # Dawn's include directory is absolute in the generated react-native-webgpu podspec.
    # Verify all normalized bytes before accepting its worktree-specific checksum.
    if before.fetch('SPEC CHECKSUMS').key?('react-native-webgpu')
      webgpu = root.join('ios/Pods/Local Podspecs/react-native-webgpu.podspec.json').read
      prefix = root.to_s + '/'
      normalized = webgpu.gsub(prefix, '${PROJECT_ROOT}/')
      unless webgpu.scan(prefix).length == 1 && Digest::SHA256.hexdigest(normalized) == 'a9697b8050e81fdf18acdf937b346b78b077340de3664643c0d8fa3a0590ec58' &&
             Digest::SHA1.hexdigest(webgpu) == after.fetch('SPEC CHECKSUMS').fetch('react-native-webgpu')
        raise 'Pinned react-native-webgpu portable podspec changed.'
      end
      before.fetch('SPEC CHECKSUMS')['react-native-webgpu'] = after.fetch('SPEC CHECKSUMS').fetch('react-native-webgpu')
    end
    if allow_storage_additions || allow_cloud_additions
      pins_file = allow_cloud_additions ? 'cloud-pods.json' : 'local-storage-pods.json'
      verify_storage_specs!(root, after, pins_file: pins_file)
      verify_storage_lock_change!(before, after, pins_file: pins_file)
    else
      verify_lock_change!(before, after)
    end
    unless after.fetch('SPEC CHECKSUMS').fetch('ExpoModulesCore') == Digest::SHA1.hexdigest(raw)
      raise 'Installed ExpoModulesCore podspec does not match Podfile.lock.'
    end
    unless lock_path.binread == root.join('ios/Pods/Manifest.lock').binread
      raise 'Podfile.lock and installed Pods/Manifest.lock differ.'
    end
    puts 'Verified pinned Pods, portable ExpoModulesCore integrity, and matching installed manifest.'
  end
end

if $PROGRAM_NAME == __FILE__
  allow_storage = ARGV == ['--allow-local-storage-additions']
  allow_cloud = ARGV == ['--allow-cloud-additions']
  abort 'Usage: bundle exec ruby tools/install_pods.rb [--allow-local-storage-additions | --allow-cloud-additions]' unless ARGV.empty? || allow_storage || allow_cloud
  begin
    RelightPods.install!(File.expand_path('..', __dir__), allow_storage_additions: allow_storage, allow_cloud_additions: allow_cloud)
  rescue StandardError => error
    warn "Pods verification failed: #{error.message}"
    exit 1
  end
end
