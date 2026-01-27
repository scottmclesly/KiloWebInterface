
### Implementation To-Do List for v0.1
-[ ] 1. Core Map Architecture & State Management
Initialize OpenLayers Map Instance: Create the base ol/Map within the control-screen div, targeting a new #map-container.
Implement WGS84 to Web Mercator Projection: Ensure all incoming Mavlink GPS coordinates (EPSG:4326) are correctly transformed using fromLonLat() for the map display.
Layer Grouping Strategy: Set up a LayerGroup for base maps to allow seamless switching and a separate VectorLayer for USV telemetry (boat icon, mission waypoints).
-[ ] 2. Multi-Source Selectable Basemaps
Implement a Layer Switcher logic that can toggle between the following sources:
NOAA BlueTopo: Configure an ol/source/XYZ or WMTS source pointing to NOAA’s tile servers for official hydrographic data.
MapTiler Ocean: Use the ol-mapbox-style plugin to render MapTiler’s vector-based bathymetry with custom depth contours.
GEBCO / ETOPO: Integrate GEBCO's global bathymetric raster tiles for deep-water coverage.
-[ ] 3. Mission-Based Tile Pre-Caching
Mission Extent Calculation: Implement a function to calculate the bounding box (Extent) of a planned mission based on current waypoints.
Offline Storage Hook: Use a library like ol-tilecache or a custom ServiceWorker to intercept tile requests during a "Pre-Cache" phase.
Seed Current Extent: Create a UI button in the "Mission Playlist" tab that downloads tiles for the current mission extent up to a specific zoom level (e.g., Level 18 for coastal work).
-[ ] 4. USV Real-Time Visualization
Dynamic Boat Marker: Update the boat feature position and rotation property in real-time using Mavlink heading_deg and gps_lat/lng.
Breadcrumb Trail: Implement a LineString vector that grows as the USV moves, providing a visual history of the path taken.
View Modes: Add a toggle for "North-Up" (static map) vs. "Head-Up" (map rotates with vessel heading).

### V0.2 Feature wishlist:

Radar/Sonar Overlay: A specialized layer that transforms raw sensor data into a semi-transparent heat map or point cloud directly over the bathymetry.
No-Go Zone (Geofencing): Allow the user to draw polygons on the map that the USV is prohibited from entering, tied to a ROS2 safety trigger.
AIS Vessel Integration: Display nearby vessels as markers using AIS data to prevent collisions during autonomous missions.
Dynamic Heave/Depth Correction: A map tool that adjusts the displayed depth values in real-time based on wave motion (heave) and tide data.




