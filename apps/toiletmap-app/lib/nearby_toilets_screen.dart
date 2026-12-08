import 'package:flutter/material.dart';
import 'package:flutter_svg/svg.dart';
import 'package:provider/provider.dart';
import 'package:toilet_map_2/feedback_page.dart';
import 'package:toilet_map_2/location/location_service.dart';

import 'display_toilets.dart';
import 'model/loo.dart';
import 'model/osm_data.dart';
import 'settings_screen.dart';
import 'util/logging.dart' as logging;

class NearbyToiletsScreen extends StatefulWidget {
  const NearbyToiletsScreen({required Key key, required this.title})
    : super(key: key);

  final String title;

  @override
  State<NearbyToiletsScreen> createState() => _NearbyToiletsScreenState();
}

class _NearbyToiletsScreenState extends State<NearbyToiletsScreen> {
  late OsmData userLocation;

  List<Loo> nearbyToilets = <Loo>[];

  late bool showMap;

  @override
  void initState() {
    super.initState();
    showMap = true;
  }

  @override
  Widget build(BuildContext context) {
    userLocation = Provider.of<OsmData>(context, listen: true);
    logging.log.info("REBUILDING First Page User location is $userLocation");
    const String assetName = 'assets/logo.svg';
    final Widget svg = SvgPicture.asset(
      assetName,
      semanticsLabel: 'App Logo',
      height: 32,
      width: 32,
    );
    return Scaffold(
      floatingActionButtonLocation: FloatingActionButtonLocation.endFloat,
      appBar: AppBar(
        backgroundColor: Theme.of(context).colorScheme.onPrimary,
        foregroundColor: Theme.of(context).colorScheme.primary,
        title: svg,
        actions: <Widget>[
          TextButton(
            child: Column(children: [Icon(Icons.replay), Text("Reload")]),
            onPressed: () {
              setState(() {
                nearbyToilets = <Loo>[];
                logging.log.info("Refresh pressed");
              });
            },
          ),
          TextButton(
            child: Column(children: [Icon(Icons.filter_list), Text("Filter")]),
            onPressed: () {
              logging.log.info("Opening filter");
              openFilters(context, () {
                setState(() {
                  nearbyToilets = <Loo>[];
                });
              });
            },
          ),
          TextButton(
            child: Column(
              children: [Icon(Icons.feedback_outlined), Text("Feedback")],
            ),
            onPressed: () async {
              logging.log.info("Opening Feedback Page");
              await Navigator.push(
                context,
                MaterialPageRoute<void>(
                  builder: (context) => const FeedbackPage(),
                ),
              );
            },
          ),
        ],
      ),
      body: FutureBuilder(
        future: LocationService.instance.locationPermissions(),
        builder: (BuildContext context, AsyncSnapshot<OsmData> snapshot) {
          if (snapshot.hasData) {
            userLocation = snapshot.data!;
            return homePage(userLocation, context, showMap, false);
          }
          return SizedBox(
            height: MediaQuery.of(context).size.height / 1.3,
            child: Center(child: CircularProgressIndicator()),
          );
        },
      ),
      floatingActionButton: FloatingActionButton(
        onPressed: () {
          setState(() {
            showMap = !showMap;
            if (showMap) {
              logging.log.info("Map enabled");
            } else {
              logging.log.info("Map disabled");
            }
          });
        },

        tooltip: (showMap) ? 'Show List' : 'Show Map',
        child: ((showMap) ? Icon(Icons.view_list) : Icon(Icons.map)),
      ),
    );
  }
}
