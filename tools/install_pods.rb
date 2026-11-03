require 'cocoapods'
require 'digest'
require 'json'
require 'pathname'

# Expo 58's local prebuilt Core podspec embeds the checkout root in its tarball
# source and extraction command. CocoaPods hashes that generated JSON literally.
# Verify every portable byte instead of weakening checksum checks for other pods.
module RelightPods
  EXPO_CORE_PORTABLE_SHA256 = '4a86328be1c98efb2198d1df0d764c68794ba3343e0f098eb3d1510fe0c0ecd8'.freeze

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

  def self.install!(root)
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
    verify_lock_change!(before, after)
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
  abort 'Usage: bundle exec ruby tools/install_pods.rb' unless ARGV.empty?
  begin
    RelightPods.install!(File.expand_path('..', __dir__))
  rescue StandardError => error
    warn "Pods verification failed: #{error.message}"
    exit 1
  end
end
