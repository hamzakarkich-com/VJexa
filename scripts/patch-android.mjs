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

// 2. Patch app/build.gradle versionName and versionCode (signing handled cleanly by sign-android-release action)
const gradlePath = 'android/app/build.gradle';
let gradle = fs.readFileSync(gradlePath, 'utf8');

gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);
gradle = gradle.replace(/versionName\s+"[^"]+"/, `versionName "${buildVer}"`);

fs.writeFileSync(gradlePath, gradle, 'utf8');
console.log(
  `Patched Android manifest & build.gradle (versionName=${buildVer}, versionCode=${versionCode})`
);
