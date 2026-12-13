import {copyFileSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';

const shareTarget = 'A84911000000000000000001';
const extensionFiles = ['assets/vendor/tldts-7.6.5.umd.min.js', 'domain-boundaries.js',
  'authority-registry.js', 'authority-identity.js', 'link-scanner.js', 'assets/vendor/tldts-LICENSE.txt',
  'assets/vendor/tldts-NOTICE.txt', 'assets/vendor/public-suffix-list-LICENSE.txt'];

export function embedShareExtension(project) {
  if (project.includes(`${shareTarget} /* ShareExtension */`)) return project;

  function change(pattern, replacement) {
    if (!pattern.test(project)) throw new Error('Review native iOS share project layout');
    project = project.replace(pattern, replacement);
  }

  function appSetting(name, pattern) {
    const values = new Set(Array.from(project.matchAll(new RegExp(`${name} = (${pattern});`, 'g')), (match) => match[1]));
    if (values.size !== 1) throw new Error(`Review ${name} before adding the iOS share extension`);
    return [...values][0];
  }

  const bundleId = appSetting('PRODUCT_BUNDLE_IDENTIFIER', '[a-zA-Z0-9.-]+');
  const version = appSetting('MARKETING_VERSION', '[0-9.]+');
  const build = appSetting('CURRENT_PROJECT_VERSION', '[0-9.]+');
  const settings = `APPLICATION_EXTENSION_API_ONLY = YES; CURRENT_PROJECT_VERSION = ${build};
				INFOPLIST_FILE = ShareExtension/Info.plist; MARKETING_VERSION = ${version};
				PRODUCT_BUNDLE_IDENTIFIER = ${bundleId}.share; PRODUCT_NAME = "$(TARGET_NAME)";
				SKIP_INSTALL = YES; SWIFT_VERSION = 5.0; TARGETED_DEVICE_FAMILY = "1,2";`;

  // Capacitor's version-locked App template provides the containing target and Products group.
  change(/(\t{4}504EC3041FED79650016851F \/\* App\.app \*\/,\n)/,
    '$1\t\t\t\tA84911000000000000000002 /* ShareExtension.appex */,\n');
  change(/(\t{4}504EC3061FED79650016851F \/\* App \*\/,\n)/,
    '$1\t\t\t\tA84911000000000000000003 /* ShareExtension */,\n');
  change(/(\t{4}504EC3021FED79650016851F \/\* Resources \*\/,\n)/,
    '$1\t\t\t\tA84911000000000000000004 /* Embed App Extensions */,\n');
  change(/(\t{3}dependencies = \(\n)(\t{3}\);)/,
    '$1\t\t\t\tA84911000000000000000005 /* Share Extension dependency */,\n$2');
  change(/(\t{4}504EC3031FED79650016851F \/\* App \*\/,\n)/,
    `$1\t\t\t\t${shareTarget} /* ShareExtension */,\n`);
  change(/\n\t};\n\trootObject = /, (ending) => `
		${shareTarget} /* ShareExtension */ = {
			isa = PBXNativeTarget;
			buildConfigurationList = A84911000000000000000006;
			buildPhases = (A84911000000000000000007, A84911000000000000000008, A84911000000000000000009,);
			buildRules = ();
			dependencies = ();
			name = ShareExtension;
			productName = ShareExtension;
			productReference = A84911000000000000000002;
			productType = "com.apple.product-type.app-extension";
		};
		A84911000000000000000002 = {isa = PBXFileReference; explicitFileType = "wrapper.app-extension";
			includeInIndex = 0; path = ShareExtension.appex; sourceTree = BUILT_PRODUCTS_DIR; };
		A84911000000000000000003 = {isa = PBXGroup; path = ShareExtension; sourceTree = "<group>";
			children = (A8491100000000000000000A, A8491100000000000000000B, A8491100000000000000000C,); };
		A84911000000000000000004 = {isa = PBXCopyFilesBuildPhase; buildActionMask = 2147483647;
			dstPath = ""; dstSubfolderSpec = 13; files = (A8491100000000000000000D,);
			name = "Embed App Extensions"; runOnlyForDeploymentPostprocessing = 0; };
		A84911000000000000000005 = {isa = PBXTargetDependency; target = ${shareTarget};
			targetProxy = A8491100000000000000000E; };
		A84911000000000000000006 = {isa = XCConfigurationList;
			buildConfigurations = (A8491100000000000000000F, A84911000000000000000010,);
			defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; };
		A84911000000000000000007 = {isa = PBXSourcesBuildPhase; buildActionMask = 2147483647;
			files = (A84911000000000000000011,); runOnlyForDeploymentPostprocessing = 0; };
		A84911000000000000000008 = {isa = PBXFrameworksBuildPhase; buildActionMask = 2147483647;
			files = (); runOnlyForDeploymentPostprocessing = 0; };
		A84911000000000000000009 = {isa = PBXResourcesBuildPhase; buildActionMask = 2147483647;
			files = (A84911000000000000000012,); runOnlyForDeploymentPostprocessing = 0; };
		A8491100000000000000000A = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift;
			path = ShareViewController.swift; sourceTree = "<group>"; };
		A8491100000000000000000B = {isa = PBXFileReference; lastKnownFileType = text.plist.xml;
			path = Info.plist; sourceTree = "<group>"; };
		A8491100000000000000000C = {isa = PBXFileReference; lastKnownFileType = folder;
			path = ShareWeb; sourceTree = "<group>"; };
		A8491100000000000000000D = {isa = PBXBuildFile; fileRef = A84911000000000000000002;
			settings = {ATTRIBUTES = (RemoveHeadersOnCopy,); }; };
		A8491100000000000000000E = {isa = PBXContainerItemProxy; containerPortal = 504EC2FC1FED79650016851F;
			proxyType = 1; remoteGlobalIDString = ${shareTarget}; remoteInfo = ShareExtension; };
		A8491100000000000000000F = {isa = XCBuildConfiguration; buildSettings = {
				${settings}
			}; name = Debug; };
		A84911000000000000000010 = {isa = XCBuildConfiguration; buildSettings = {
				${settings}
			}; name = Release; };
		A84911000000000000000011 = {isa = PBXBuildFile; fileRef = A8491100000000000000000A; };
		A84911000000000000000012 = {isa = PBXBuildFile; fileRef = A8491100000000000000000C; };${ending}`);
  return project;
}

export function prepareIosShare(mobile, webBundle) {
  const ios = join(mobile, 'ios', 'App');
  const native = join(mobile, 'native', 'ios');
  const target = join(ios, 'ShareExtension');
  const web = join(target, 'ShareWeb');
  const project = join(ios, 'App.xcodeproj', 'project.pbxproj');
  const integrated = embedShareExtension(readFileSync(project, 'utf8'));
  mkdirSync(web, {recursive: true});
  copyFileSync(join(native, 'ShareViewController.swift'), join(target, 'ShareViewController.swift'));
  copyFileSync(join(native, 'ShareInfo.plist'), join(target, 'Info.plist'));
  copyFileSync(join(native, 'share.html'), join(web, 'share.html'));
  for (const file of extensionFiles) {
    const destination = join(web, file);
    mkdirSync(dirname(destination), {recursive: true});
    copyFileSync(join(webBundle, file), destination);
  }
  writeFileSync(project, integrated);
}
