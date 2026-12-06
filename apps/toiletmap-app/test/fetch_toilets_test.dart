import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:latlong2/latlong.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:toilet_map_2/model/osm_data.dart';
import 'package:toilet_map_2/util/map_util.dart';

// fetchToilets() uses the top-level http functions, so http.runWithClient
// swaps in a MockClient for the duration of each call. No request leaves
// the machine.
void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  final location = LatLng(52.0261217, 0.1203017);

  test('fetchToilets asks the API for loos near the location', () async {
    late Uri requested;
    final client = MockClient((request) async {
      requested = request.url;
      return http.Response(
        jsonEncode({
          'data': {
            'loosByProximity': [
              {
                'id': 'abc123',
                'name': 'Market Square',
                'active': true,
                'location': {'lat': 52.026, 'lng': 0.12},
                'accessible': true,
                'openingTimes': [
                  ['09:00', '17:00'],
                  [],
                  [],
                  [],
                  [],
                  [],
                  [],
                ],
              },
              {
                'id': 'def456',
                'active': true,
                'location': {'lat': 52.027, 'lng': 0.121},
              },
            ],
          },
        }),
        200,
        headers: {'content-type': 'application/json'},
      );
    });

    final response = await http.runWithClient(
      () => MapUtil.instance.fetchToilets(OsmData(location: location)),
      () => client,
    );

    expect(requested.host, 'www.toiletmap.org.uk');
    expect(requested.path, '/api/');
    final query = requested.queryParameters['query']!;
    expect(query, contains('loosByProximity'));
    expect(query, contains('lat: 52.0261217'));
    expect(query, contains('lng: 0.1203017'));
    expect(query, contains('maxDistance: 2000'));

    final loos = response.data.loosByProximity;
    expect(loos, hasLength(2));
    expect(loos.first.id, 'abc123');
    expect(loos.first.name, 'Market Square');
    expect(loos.first.accessible, isTrue);
    expect(loos.first.location.toLatLng(), const LatLng(52.026, 0.12));
    // Missing fields fall back to the model's defaults.
    expect(loos.last.name, 'This loo has no name');
    expect(loos.last.accessible, isFalse);
  });

  test('fetchToilets throws when the API does not answer 200', () async {
    final client = MockClient((_) async => http.Response('busy', 503));

    await expectLater(
      http.runWithClient(
        () => MapUtil.instance.fetchToilets(OsmData(location: location)),
        () => client,
      ),
      throwsException,
    );
  });
}
