const fs = require('fs');
const path = require('path');

// 1. Patch ReactNativeFirebaseModule.kt for Kotlin nullability compatibility
const kotlinModuleFile = path.join(
  __dirname,
  '..',
  'node_modules',
  '@react-native-firebase',
  'app',
  'android',
  'src',
  'reactnative',
  'java',
  'io',
  'invertase',
  'firebase',
  'common',
  'ReactNativeFirebaseModule.kt'
);

if (fs.existsSync(kotlinModuleFile)) {
  let content = fs.readFileSync(kotlinModuleFile, 'utf8');
  let modified = false;

  const targetStr = 'promise!!.reject(code, message, userInfoMap)';
  const replacementStr = 'promise!!.reject(code ?: "", message ?: "", userInfoMap)';

  if (content.includes(targetStr)) {
    content = content.replaceAll(targetStr, replacementStr);
    fs.writeFileSync(kotlinModuleFile, content, 'utf8');
    console.log('[patch-firebase] Successfully patched ReactNativeFirebaseModule.kt for Kotlin nullability compatibility');
    modified = true;
  }

  if (!modified && content.includes(replacementStr)) {
    console.log('[patch-firebase] ReactNativeFirebaseModule.kt already patched');
  }
} else {
  console.log('[patch-firebase] ReactNativeFirebaseModule.kt not found (skipping)');
}

// 2. Patch @react-native-firebase/crashlytics to export getCrashlytics as default export
const crashlyticsFiles = [
  path.join(__dirname, '..', 'node_modules', '@react-native-firebase', 'crashlytics', 'dist', 'module', 'index.js'),
  path.join(__dirname, '..', 'node_modules', '@react-native-firebase', 'crashlytics', 'lib', 'index.ts')
];

for (const filePath of crashlyticsFiles) {
  if (fs.existsSync(filePath)) {
    let content = fs.readFileSync(filePath, 'utf8');
    if (!content.includes('export default getCrashlytics')) {
      content += '\nexport default getCrashlytics;\n';
      fs.writeFileSync(filePath, content, 'utf8');
      console.log(`[patch-firebase] Successfully patched ${path.basename(filePath)} with default export`);
    } else {
      console.log(`[patch-firebase] ${path.basename(filePath)} already has default export`);
    }
  }
}


