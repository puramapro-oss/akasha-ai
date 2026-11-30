const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')
const { withNativeWind } = require('nativewind/metro')

const config = getDefaultConfig(__dirname)

// The mobile and web chat share one public model catalogue and SSE decoder.
config.watchFolders = [...config.watchFolders, path.resolve(__dirname, '../src/lib')]

module.exports = withNativeWind(config, { input: './global.css' })
