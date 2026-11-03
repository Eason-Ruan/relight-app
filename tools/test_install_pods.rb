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
