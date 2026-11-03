require 'xcodeproj'

# Idempotent helper for the checked-in native host; run after intentionally regenerating it.
root = File.expand_path('..', __dir__)
project = Xcodeproj::Project.open(File.join(root, 'ios/Relight.xcodeproj'))
unless project.targets.any? { |target| target.name == 'RelightTests' }
  app = project.targets.find { |target| target.name == 'Relight' }
  tests = project.new_target(:unit_test_bundle, 'RelightTests', :ios, '26.0')
  tests.add_dependency(app)
  group = project.main_group.new_group('RelightTests', 'RelightTests')
  tests.add_file_references([group.new_file('RuntimeIntegrationTests.swift')])
  tests.build_configurations.each do |config|
    config.build_settings.merge!({
      'PRODUCT_BUNDLE_IDENTIFIER' => 'com.easonruan.relightapp.tests',
      'GENERATE_INFOPLIST_FILE' => 'YES',
      'SWIFT_VERSION' => '5.0',
      'TARGETED_DEVICE_FAMILY' => '1',
      'TEST_HOST' => '$(BUILT_PRODUCTS_DIR)/Relight.app/Relight',
      'BUNDLE_LOADER' => '$(TEST_HOST)',
      'CODE_SIGNING_ALLOWED' => 'NO'
    })
  end
  scheme = Xcodeproj::XCScheme.new
  scheme.add_build_target(app)
  scheme.add_test_target(tests)
  scheme.set_launch_target(app)
  scheme.save_as(project.path, 'Relight', true)
  project.save
end
