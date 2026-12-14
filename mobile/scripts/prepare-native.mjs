import {execFileSync} from 'node:child_process';
import {copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildBundle} from './sync-web.mjs';
import {prepareIosShare} from './prepare-ios-share.mjs';

const mobile = dirname(dirname(fileURLToPath(import.meta.url)));
const native = join(mobile, 'native');
const cap = join(mobile, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor');
const approved = JSON.parse(readFileSync(join(native, 'approved-external.json'), 'utf8'));
const replacePaths = (source) => {
  const marker = '/* approved external URLs inserted by prepare-native */';
  if (!source.includes(marker)) throw new Error('Native URL policy marker is missing');
  return source.replace(marker, approved.map((url) => JSON.stringify(url)).join(',\n        '));
};
const copy = (source, target) => copyFileSync(join(native, source), target);
const edit = (path, pattern, replacement) => {
  const source = readFileSync(path, 'utf8');
  if (!pattern.test(source)) throw new Error('Unexpected native template structure: ' + path);
  writeFileSync(path, source.replace(pattern, replacement));
};

function customizeAndroid() {
  const android = join(mobile, 'android');
  const main = join(android, 'app', 'src', 'main');
  const java = join(main, 'java', 'sa', 'latenkhade', 'awareness');
  const resources = join(main, 'res');
  copy('android/AndroidManifest.xml', join(main, 'AndroidManifest.xml'));
  copy('android/backup-exclusions.xml', join(resources, 'xml', 'backup_exclusions.xml'));
  copy('android/MainActivity.java', join(java, 'MainActivity.java'));
  copy('android/LatenkhadeVoice.java', join(java, 'LatenkhadeVoice.java'));
  writeFileSync(join(java, 'LatenkhadeBridge.java'),
    replacePaths(readFileSync(join(native, 'android', 'LatenkhadeBridge.java'), 'utf8')));
  const appTest = join(android, 'app', 'src', 'test', 'java', 'sa', 'latenkhade', 'awareness');
  mkdirSync(appTest, {recursive: true});
  copy('android/ExternalPolicyTest.java', join(appTest, 'ExternalPolicyTest.java'));
  copy('android/VoiceRecognitionPolicyTest.java', join(appTest, 'VoiceRecognitionPolicyTest.java'));
  copy('android/brand-launcher.xml', join(resources, 'drawable', 'brand_launcher.xml'));
  edit(join(resources, 'values', 'styles.xml'), /(<style name="AppTheme\.NoActionBarLaunch"[^>]*>)[\s\S]*?(<\/style>)/,
    '$1\n        <item name="windowSplashScreenBackground">#123A40</item>\n' +
    '        <item name="windowSplashScreenAnimatedIcon">@drawable/brand_launcher</item>\n' +
    '        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>\n    $2');
  const wrapper = join(android, 'gradle', 'wrapper', 'gradle-wrapper.properties');
  const checksum = 'distributionSha256Sum=ed1a8d686605fd7c23bdf62c7fc7add1c5b23b2bbc3721e661934ef4a4911d7c';
  const configuration = readFileSync(wrapper, 'utf8');
  if (!configuration.includes('gradle-8.14.3-all.zip')) throw new Error('Update the pinned Gradle archive checksum');
  if (!configuration.includes(checksum)) writeFileSync(wrapper, configuration.trimEnd() + '\n' + checksum + '\n');
}

function customizeIos() {
  const app = join(mobile, 'ios', 'App', 'App');
  const storyboard = join(app, 'Base.lproj');
  edit(join(storyboard, 'Main.storyboard'), /customClass="(?:CAPBridgeViewController|LatenkhadeViewController)" customModule="(?:Capacitor|App)"(?: customModuleProvider="target")?/,
    'customClass="LatenkhadeViewController" customModule="App" customModuleProvider="target"');
  const delegate = join(app, 'AppDelegate.swift');
  const marker = '// Compiled in the App target alongside the generated AppDelegate.';
  const original = readFileSync(delegate, 'utf8').split(marker, 1)[0].trimEnd();
  const overlay = replacePaths(readFileSync(join(native, 'ios', 'LatenkhadeBridge.swift'), 'utf8'));
  const voice = readFileSync(join(native, 'ios', 'LatenkhadeVoice.swift'), 'utf8');
  writeFileSync(delegate, original + '\n\n' + overlay + '\n' + voice);
  const info = join(app, 'Info.plist');
  const appInfo = readFileSync(info, 'utf8');
  const descriptions = {
    NSMicrophoneUsageDescription: 'يستخدم لاتنخدع الميكروفون عندما تضغط «تكلم معي» لتنفيذ أمر قصير.',
    NSSpeechRecognitionUsageDescription: 'يفسّر لاتنخدع أوامرك العربية على جهازك عند دعم التعرف المحلي.'
  };
  const permissions = Object.entries(descriptions)
    .filter(([key]) => !appInfo.includes(`<key>${key}</key>`))
    .map(([key, description]) => `<key>${key}</key>\n\t<string>${description}</string>\n\t`).join('');
  if (permissions) edit(info, /<key>LSRequiresIPhoneOS<\/key>/, (key) => permissions + key);
  const assets = join(app, 'Assets.xcassets');
  copy('artwork/app-icon.png', join(assets, 'AppIcon.appiconset', 'AppIcon-512@2x.png'));
  const splash = join(assets, 'Splash.imageset');
  rmSync(splash, {recursive: true, force: true});
  mkdirSync(splash);
  copy('artwork/splash.png', join(splash, 'brand-splash.png'));
  writeFileSync(join(splash, 'Contents.json'), JSON.stringify({
    images: [{idiom: 'universal', filename: 'brand-splash.png'}],
    info: {version: 1, author: 'xcode'}
  }, null, 2) + '\n');
  edit(join(storyboard, 'LaunchScreen.storyboard'), /contentMode="scaleAspect(?:Fill|Fit)"/, 'contentMode="scaleAspectFit"');
  edit(join(storyboard, 'LaunchScreen.storyboard'), /<color key="backgroundColor"[^>]*\/>/,
    '<color key="backgroundColor" red="0.070588" green="0.227451" blue="0.25098" alpha="1" colorSpace="custom" customColorSpace="sRGB"/>');
  edit(join(storyboard, 'LaunchScreen.storyboard'), /<image name="Splash" width="[\d.]+" height="[\d.]+"\/>/,
    '<image name="Splash" width="360" height="360"/>');
}

const platform = process.argv[2];
if (!['android', 'ios'].includes(platform)) throw new Error('Choose android or ios');
const webBundle = buildBundle();
const runCap = (...args) => execFileSync(process.execPath, [cap, ...args], {cwd: mobile, stdio: 'inherit'});
if (!existsSync(join(mobile, platform))) {
  runCap('add', platform, ...(platform === 'ios' ? ['--packagemanager', 'SPM'] : []));
}
if (platform === 'android') customizeAndroid();
else customizeIos();
runCap('sync', platform);
if (platform === 'ios') prepareIosShare(mobile, webBundle.output);
