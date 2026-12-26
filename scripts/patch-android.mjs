import fs from 'node:fs';

const buildVer = process.env.BUILD_VER;
const versionCode = process.env.VERSION_CODE;

if (!buildVer || !versionCode || !/^\d+$/.test(versionCode)) {
  console.error('BUILD_VER and numeric VERSION_CODE env vars are required.');
  process.exit(1);
}

// 1. Patch AndroidManifest.xml (portrait lock, cleartext LAN WS, camera/mic/media permissions)
const manifestPath = 'android/app/src/main/AndroidManifest.xml';
let manifest = fs.readFileSync(manifestPath, 'utf8');

if (!manifest.includes('android:usesCleartextTraffic')) {
  manifest = manifest.replace(
    '<application',
    '<application\n        android:usesCleartextTraffic="true"'
  );
}
if (!manifest.includes('android:screenOrientation')) {
  manifest = manifest.replace(
    /android:name="\.MainActivity"/,
    'android:name=".MainActivity"\n            android:screenOrientation="portrait"'
  );
}

const permissions = [
  'android.permission.INTERNET',
  'android.permission.CAMERA',
  'android.permission.RECORD_AUDIO',
  'android.permission.READ_MEDIA_VIDEO',
  'android.permission.READ_MEDIA_IMAGES',
];

for (const perm of permissions) {
  const tag = `<uses-permission android:name="${perm}" />`;
  if (!manifest.includes(perm)) {
    manifest = manifest.replace('</manifest>', `    ${tag}\n</manifest>`);
  }
}
fs.writeFileSync(manifestPath, manifest, 'utf8');

// 2. Patch app/build.gradle versionName, versionCode, and release signing config hooks
const gradlePath = 'android/app/build.gradle';
let gradle = fs.readFileSync(gradlePath, 'utf8');

gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);
gradle = gradle.replace(/versionName\s+"[^"]+"/, `versionName "${buildVer}"`);

if (!gradle.includes('SIGNING_KEY_FILE')) {
  gradle = gradle.replace(
    /(buildTypes\s*\{[\s\S]*?release\s*\{)/,
    '$1\n            if (System.getenv("SIGNING_KEY_FILE")) {\n                signingConfig signingConfigs.release\n            }'
  );

  const signingBlock = [
    '    signingConfigs {',
    '        release {',
    '            if (System.getenv("SIGNING_KEY_FILE")) {',
    '                storeFile file(System.getenv("SIGNING_KEY_FILE"))',
    '                storePassword System.getenv("KEY_STORE_PASSWORD")',
    '                keyAlias System.getenv("KEY_ALIAS")',
    '                keyPassword System.getenv("KEY_PASSWORD")',
    '            }',
    '        }',
    '    }',
    '',
  ].join('\n');

  gradle = gradle.replace('buildTypes {', `${signingBlock}\n    buildTypes {`);
}

fs.writeFileSync(gradlePath, gradle, 'utf8');
console.log(`Patched Android manifest & build.gradle (versionName=${buildVer}, versionCode=${versionCode})`);
