// Verifies the installed Tellus audio engine kits of this plugin. Run it in the app that depends on tellus_audio_sdk:
//   dart run tellus_audio_sdk:check [--platform ios|android]
import 'dart:io';

import 'package:tellus_audio_sdk/src/engine_installer.dart';

const _usage = 'Usage: dart run tellus_audio_sdk:check [--platform ios|android]';

Future<void> main(List<String> arguments) async {
  if (arguments.length == 1 && (arguments.first == '--help' || arguments.first == '-h')) {
    stdout.writeln(_usage);
    return;
  }
  try {
    final options = parseOptions(arguments, const {'--platform'}, _usage);
    final targets = selectTargets(options['--platform'] ?? Platform.environment['TELLUS_AUDIO_ENGINE_PLATFORM']);
    checkEngine(await findPluginRoot(), targets);
    stdout.writeln('[tellus-audio-sdk] binary assets verified: ${targets.join(', ')}');
  } on Exception catch (error) {
    stderr.writeln('[tellus-audio-sdk] $error');
    exitCode = 1;
  }
}
