// Gives Gradle more room when it builds the Android app.
//
// The generated android/gradle.properties allows 2 GB of heap and 512 MB of
// Metaspace. Since expo-updates came in (with its KSP step), a release build
// ran out of Metaspace on 13 December 2026. The android/ folder is generated,
// so the setting lives here, where prebuild on EAS picks it up too.
const { withGradleProperties } = require('expo/config-plugins');

const JVM_ARGS = '-Xmx4096m -XX:MaxMetaspaceSize=1536m';

module.exports = function withGradleMemory(config) {
  return withGradleProperties(config, (config) => {
    const items = config.modResults.filter(
      (item) => !(item.type === 'property' && item.key === 'org.gradle.jvmargs'),
    );
    items.push({ type: 'property', key: 'org.gradle.jvmargs', value: JVM_ARGS });
    config.modResults = items;
    return config;
  });
};
