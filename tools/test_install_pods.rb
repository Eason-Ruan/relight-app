require 'tmpdir'
require_relative 'install_pods'

checks = 0
assert = lambda do |condition, message|
  raise message unless condition
  checks += 1
end
rejects = lambda do |message, &body|
  failed = false
  begin
    body.call
  rescue StandardError
    failed = true
  end
  assert.call(failed, message)
end
base = {
  'PODS' => ['ExpoModulesCore (58.0.29)', 'React-Core-prebuilt (0.88.1)'],
  'DEPENDENCIES' => ['ExpoModulesCore', 'React-Core-prebuilt'],
  'EXTERNAL SOURCES' => { 'React-Core-prebuilt' => { 'podspec' => '../node_modules/react-native/React-Core-prebuilt.podspec' } },
  'SPEC CHECKSUMS' => { 'ExpoModulesCore' => 'a' * 40, 'React-Core-prebuilt' => 'b' * 40 },
  'PODFILE CHECKSUM' => 'c' * 40,
  'COCOAPODS' => '1.17.0'
}
copy = -> { Marshal.load(Marshal.dump(base)) }
changed = copy.call
changed['SPEC CHECKSUMS']['ExpoModulesCore'] = 'd' * 40
RelightPods.verify_lock_change!(base, changed)
assert.call(base['SPEC CHECKSUMS']['ExpoModulesCore'] == 'a' * 40, 'Verification must not mutate its baseline')
changed['SPEC CHECKSUMS']['React-Core-prebuilt'] = 'e' * 40
rejects.call('An unrelated pod checksum change must fail') { RelightPods.verify_lock_change!(base, changed) }
changed = copy.call
changed['PODS'][1] = 'React-Core-prebuilt (0.89.0)'
rejects.call('A dependency version change must fail') { RelightPods.verify_lock_change!(base, changed) }
changed = copy.call
changed['EXTERNAL SOURCES']['React-Core-prebuilt']['podspec'] = 'other.podspec'
rejects.call('A dependency source change must fail') { RelightPods.verify_lock_change!(base, changed) }
changed = copy.call
changed['PODFILE CHECKSUM'] = 'f' * 40
rejects.call('An unreviewed Podfile change must fail') { RelightPods.verify_lock_change!(base, changed) }
changed = copy.call
changed['SPEC CHECKSUMS'].delete('ExpoModulesCore')
rejects.call('Removing the allowed pod checksum must fail') { RelightPods.verify_lock_change!(base, changed) }
Dir.mktmpdir('relight-pod-path-') do |first|
  Dir.mktmpdir('relight-pod-path-') do |second|
    one = "source=file://#{first}/node_modules/core.tar.gz\nTARBALL=#{first}/node_modules/core.tar.gz"
    two = one.gsub(first, second)
    assert.call(RelightPods.portable_expo_json(one, first) == RelightPods.portable_expo_json(two, second), 'Only checkout-root differences should normalize identically')
    rejects.call('Unexpected extra checkout paths must fail') { RelightPods.portable_expo_json(one + "\n#{first}/other", first) }
    rejects.call('Foreign checkout paths must fail') { RelightPods.portable_expo_json(one, second) }
    rejects.call('Unapproved portable spec contents must fail') { RelightPods.verify_portable_spec!(one, first) }
  end
end
puts "PASS #{checks} strict Pods integrity checks"


storage = copy.call
storage['EXTERNAL SOURCES'] = storage.fetch('EXTERNAL SOURCES').dup
pins = JSON.parse(File.read(File.join(__dir__, 'local-storage-pods.json')))
pins.each do |name, pin|
  source = "../node_modules/#{pin.fetch('package')}/ios/#{name}.podspec"
  storage['PODS'] << { "#{name} (#{pin.fetch('version')})" => ['ExpoModulesCore'] }
  storage['DEPENDENCIES'] << "#{name} (from `#{source}`)"
  storage['EXTERNAL SOURCES'][name] = { :podspec => source }
  storage['SPEC CHECKSUMS'][name] = 'f' * 40
end
RelightPods.verify_storage_lock_change!(base, storage)
assert.call(true, 'Explicit pinned storage additions accepted')
rejects.call('Default strict mode must not permit new pods') { RelightPods.verify_lock_change!(base, storage) }
wrong = Marshal.load(Marshal.dump(storage))
wrong['PODS'].map! { |entry| entry.is_a?(Hash) && entry.keys.first.start_with?('ExpoSQLite') ? {'ExpoSQLite (99.0.0)' => ['ExpoModulesCore']} : entry }
rejects.call('Unpinned storage version rejected') { RelightPods.verify_storage_lock_change!(base, wrong) }
wrong = Marshal.load(Marshal.dump(storage))
wrong['SPEC CHECKSUMS']['React-Core-prebuilt'] = '1' * 40
rejects.call('Existing pod change still rejected in storage mode') { RelightPods.verify_storage_lock_change!(base, wrong) }
puts "PASS #{checks} total Pods integrity checks, including scoped storage additions"
cloud = copy.call
JSON.parse(File.read(File.join(__dir__, 'cloud-pods.json'))).each do |name, pin|
  source = "../node_modules/#{pin.fetch('package')}/ios/#{name}.podspec"
  cloud['PODS'] << { "#{name} (#{pin.fetch('version')})" => ['ExpoModulesCore'] }
  cloud['DEPENDENCIES'] << "#{name} (from #{96.chr}#{source}#{96.chr})"
  cloud['EXTERNAL SOURCES'][name] = { :podspec => source }
  cloud['SPEC CHECKSUMS'][name] = 'f' * 40
end
RelightPods.verify_storage_lock_change!(base, cloud, pins_file: 'cloud-pods.json')
assert.call(true, 'Pinned cloud dependency additions accepted')
rejects.call('Storage-only mode rejects cloud additions') { RelightPods.verify_storage_lock_change!(base, cloud) }
wrong = Marshal.load(Marshal.dump(cloud))
wrong['PODS'].map! { |entry| entry.is_a?(Hash) && entry.keys.first.start_with?('ExpoSecureStore') ? {'ExpoSecureStore (99.0.0)' => ['ExpoModulesCore']} : entry }
rejects.call('Unpinned credential storage rejected') { RelightPods.verify_storage_lock_change!(base, wrong, pins_file: 'cloud-pods.json') }
puts "PASS #{checks} total Pods integrity checks, including cloud additions"

directory_cloud = Marshal.load(Marshal.dump(cloud))
pins = JSON.parse(File.read(File.join(__dir__, 'cloud-pods.json')))
pins.each_key do |name|
  file = directory_cloud.fetch('EXTERNAL SOURCES').fetch(name).fetch(:podspec)
  dir = File.dirname(file)
  directory_cloud.fetch('EXTERNAL SOURCES')[name] = { :path => dir }
  directory_cloud.fetch('DEPENDENCIES').map! { |value| value.gsub(file, dir) }
end
RelightPods.verify_storage_lock_change!(base, directory_cloud, pins_file: 'cloud-pods.json')
assert.call(true, 'Pinned cloud pods from local package directories accepted')
wrong = Marshal.load(Marshal.dump(directory_cloud))
wrong.fetch('EXTERNAL SOURCES').fetch('ExpoCrypto')[:path] = '../untrusted/ios'
rejects.call('Unrelated local directory rejected') { RelightPods.verify_storage_lock_change!(base, wrong, pins_file: 'cloud-pods.json') }
puts "PASS #{checks} total Pods integrity checks"
