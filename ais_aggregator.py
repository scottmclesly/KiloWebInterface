"""
AIS Data Aggregation Module for Kilo USV Control Dashboard

Aggregates AIS data from:
- Local UDP source (AIS-catcher JSON output)
- Online WebSocket source (AISStream.io)

Broadcasts unified AIS target data to WebSocket clients.
"""

import asyncio
import json
import logging
import time
from dataclasses import dataclass, asdict
from typing import Dict, Optional, Callable, Any, List
from enum import Enum

logger = logging.getLogger(__name__)


class AISSource(Enum):
    """AIS data source modes."""
    LOCAL = "local"
    ONLINE = "online"
    MERGED = "merged"


@dataclass
class AISTarget:
    """Unified AIS target data structure."""
    mmsi: int              # 9-digit Maritime Mobile Service Identity
    name: str              # Vessel name (max 20 chars)
    lat: float             # Latitude in decimal degrees
    lon: float             # Longitude in decimal degrees
    cog: float             # Course over ground (0-360 degrees)
    sog: float             # Speed over ground (knots)
    heading: Optional[float]  # True heading (may differ from COG)
    ship_type: int         # AIS ship type code (0-99)
    source: str            # "local" | "online"
    timestamp: float       # Unix timestamp of last update

    def to_dict(self) -> Dict[str, Any]:
        """Convert to dictionary for JSON serialization."""
        return asdict(self)


class AISAggregator:
    """
    Manages AIS data from multiple sources and broadcasts to WebSocket clients.

    Supports:
    - Local UDP listener for AIS-catcher JSON output
    - Online WebSocket client for AISStream.io
    - Configurable stale target pruning
    - Runtime configuration updates via WebSocket commands
    """

    def __init__(self, broadcast_callback: Callable[[str], Any]):
        """
        Initialize AIS aggregator.

        Args:
            broadcast_callback: Async function to broadcast messages to WebSocket clients.
                               Should accept a JSON string.
        """
        self.broadcast_callback = broadcast_callback
        self.targets: Dict[int, AISTarget] = {}  # Keyed by MMSI

        # Source mode
        self.source_mode = AISSource.LOCAL
        self.enabled = False

        # Local UDP configuration
        self.local_host = "192.168.0.127"  # Default AIS-catcher host
        self.local_port = 10110            # Default AIS-catcher JSON port
        self._local_transport: Optional[asyncio.DatagramTransport] = None
        self._local_protocol: Optional['AISUDPProtocol'] = None

        # Online configuration (AISStream.io)
        self.online_api_key: Optional[str] = None
        self.online_url = "wss://stream.aisstream.io/v0/stream"
        self._online_task: Optional[asyncio.Task] = None
        self._online_ws = None

        # Pruning configuration
        self.stale_timeout_seconds = 600  # 10 minutes default

        # Broadcast configuration
        self.broadcast_interval_seconds = 1.0  # Send updates every second

        # Background tasks
        self._prune_task: Optional[asyncio.Task] = None
        self._broadcast_task: Optional[asyncio.Task] = None
        self._running = False

    async def start(self) -> None:
        """Start all AIS workers based on current configuration."""
        if self._running:
            return

        self._running = True
        logger.info("[AIS] Starting aggregator...")

        # Start background workers
        self._prune_task = asyncio.create_task(self._prune_worker())
        self._broadcast_task = asyncio.create_task(self._broadcast_worker())

        # Start data sources if enabled
        if self.enabled:
            await self._start_sources()

        logger.info("[AIS] Aggregator started")

    async def stop(self) -> None:
        """Stop all AIS workers and close connections."""
        self._running = False
        logger.info("[AIS] Stopping aggregator...")

        # Cancel background tasks
        for task in [self._prune_task, self._broadcast_task, self._online_task]:
            if task and not task.done():
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass

        # Close local UDP
        await self._stop_local_listener()

        # Close online WebSocket
        await self._stop_online_client()

        logger.info("[AIS] Aggregator stopped")

    async def _start_sources(self) -> None:
        """Start data sources based on source_mode."""
        if self.source_mode in (AISSource.LOCAL, AISSource.MERGED):
            await self._start_local_listener()

        if self.source_mode in (AISSource.ONLINE, AISSource.MERGED):
            await self._start_online_client()

    async def _stop_sources(self) -> None:
        """Stop all data sources."""
        await self._stop_local_listener()
        await self._stop_online_client()

    # =========================================================================
    # LOCAL UDP LISTENER (AIS-catcher)
    # =========================================================================

    async def _start_local_listener(self) -> None:
        """Start UDP listener for AIS-catcher JSON output."""
        if self._local_transport:
            return  # Already running

        try:
            loop = asyncio.get_running_loop()

            # Create UDP endpoint
            transport, protocol = await loop.create_datagram_endpoint(
                lambda: AISUDPProtocol(self._on_local_data),
                local_addr=("0.0.0.0", self.local_port)
            )

            self._local_transport = transport
            self._local_protocol = protocol

            logger.info(f"[AIS] Local UDP listener started on port {self.local_port}")

        except Exception as e:
            logger.error(f"[AIS] Failed to start local UDP listener: {e}")

    async def _stop_local_listener(self) -> None:
        """Stop local UDP listener."""
        if self._local_transport:
            self._local_transport.close()
            self._local_transport = None
            self._local_protocol = None
            logger.info("[AIS] Local UDP listener stopped")

    def _on_local_data(self, data: bytes, addr: tuple) -> None:
        """
        Handle incoming UDP data from AIS-catcher.

        AIS-catcher JSON format (one message per line):
        {"class":"AIS","device":"stdin","type":1,"repeat":0,"mmsi":123456789,
         "status":0,"turn":0,"speed":10.5,"accuracy":true,"lon":-122.5,"lat":37.8,
         "course":180.0,"heading":175,"second":30,"maneuver":0,"raim":false,
         "radio":0}
        """
        try:
            # AIS-catcher may send multiple JSON objects per packet
            text = data.decode('utf-8', errors='ignore')

            for line in text.strip().split('\n'):
                if not line:
                    continue

                try:
                    msg = json.loads(line)
                    target = self._parse_ais_catcher_message(msg)
                    if target:
                        self._update_target(target)
                except json.JSONDecodeError:
                    continue

        except Exception as e:
            logger.debug(f"[AIS] Error parsing local data: {e}")

    def _parse_ais_catcher_message(self, msg: dict) -> Optional[AISTarget]:
        """
        Parse AIS-catcher JSON message into AISTarget.

        Handles message types 1, 2, 3 (position reports) and type 5 (static data).
        """
        if msg.get("class") != "AIS":
            return None

        mmsi = msg.get("mmsi")
        if not mmsi:
            return None

        msg_type = msg.get("type", 0)

        # Position report (types 1, 2, 3) or type 18/19 (Class B)
        if msg_type in (1, 2, 3, 18, 19):
            lat = msg.get("lat")
            lon = msg.get("lon")

            # Skip invalid coordinates
            if lat is None or lon is None:
                return None
            if lat == 91.0 or lon == 181.0:  # AIS "not available" values
                return None

            # Get existing target for name/type or create new
            existing = self.targets.get(mmsi)

            return AISTarget(
                mmsi=mmsi,
                name=existing.name if existing else "",
                lat=lat,
                lon=lon,
                cog=msg.get("course", 0.0),
                sog=msg.get("speed", 0.0),
                heading=msg.get("heading") if msg.get("heading", 511) != 511 else None,
                ship_type=existing.ship_type if existing else 0,
                source="local",
                timestamp=time.time()
            )

        # Static and voyage data (type 5) - updates name and ship type
        elif msg_type == 5:
            existing = self.targets.get(mmsi)
            if existing:
                existing.name = msg.get("shipname", existing.name).strip()
                existing.ship_type = msg.get("shiptype", existing.ship_type)
                existing.timestamp = time.time()
            else:
                # Create placeholder with static data, position will come later
                return AISTarget(
                    mmsi=mmsi,
                    name=msg.get("shipname", "").strip(),
                    lat=0.0,
                    lon=0.0,
                    cog=0.0,
                    sog=0.0,
                    heading=None,
                    ship_type=msg.get("shiptype", 0),
                    source="local",
                    timestamp=time.time()
                )

        # Static data report (types 24A, 24B for Class B)
        elif msg_type == 24:
            existing = self.targets.get(mmsi)
            if existing:
                if "shipname" in msg:
                    existing.name = msg.get("shipname", existing.name).strip()
                if "shiptype" in msg:
                    existing.ship_type = msg.get("shiptype", existing.ship_type)
                existing.timestamp = time.time()

        return None

    # =========================================================================
    # ONLINE WEBSOCKET CLIENT (AISStream.io)
    # =========================================================================

    async def _start_online_client(self) -> None:
        """Start WebSocket client for AISStream.io."""
        if self._online_task and not self._online_task.done():
            return  # Already running

        if not self.online_api_key:
            logger.warning("[AIS] Online source enabled but no API key configured")
            return

        self._online_task = asyncio.create_task(self._online_client_loop())

    async def _stop_online_client(self) -> None:
        """Stop online WebSocket client."""
        if self._online_task and not self._online_task.done():
            self._online_task.cancel()
            try:
                await self._online_task
            except asyncio.CancelledError:
                pass
            self._online_task = None

        if self._online_ws:
            await self._online_ws.close()
            self._online_ws = None

    async def _online_client_loop(self) -> None:
        """
        WebSocket client loop for AISStream.io.

        Reconnects automatically on disconnect.
        """
        try:
            import websockets
        except ImportError:
            logger.error("[AIS] websockets package required for online source. Install with: pip install websockets")
            return

        while self._running and self.enabled:
            try:
                logger.info(f"[AIS] Connecting to AISStream.io...")

                async with websockets.connect(self.online_url) as ws:
                    self._online_ws = ws

                    # Send subscription message
                    # AISStream requires bounding box or MMSI list
                    subscribe_msg = {
                        "APIKey": self.online_api_key,
                        "BoundingBoxes": [
                            # World coverage - adjust as needed
                            [[-90, -180], [90, 180]]
                        ],
                        "FilterMessageTypes": ["PositionReport"]
                    }
                    await ws.send(json.dumps(subscribe_msg))
                    logger.info("[AIS] Connected to AISStream.io")

                    # Receive messages
                    async for message in ws:
                        if not self._running:
                            break
                        try:
                            data = json.loads(message)
                            target = self._parse_aisstream_message(data)
                            if target:
                                self._update_target(target)
                        except json.JSONDecodeError:
                            continue

            except asyncio.CancelledError:
                break
            except Exception as e:
                logger.warning(f"[AIS] Online connection error: {e}. Reconnecting in 10s...")
                await asyncio.sleep(10)

        self._online_ws = None

    def _parse_aisstream_message(self, msg: dict) -> Optional[AISTarget]:
        """
        Parse AISStream.io message into AISTarget.

        AISStream format:
        {
            "MessageType": "PositionReport",
            "MetaData": {"MMSI": 123456789, "ShipName": "VESSEL NAME", ...},
            "Message": {
                "PositionReport": {
                    "Latitude": 37.8,
                    "Longitude": -122.5,
                    "Cog": 180.0,
                    "Sog": 10.5,
                    "TrueHeading": 175,
                    ...
                }
            }
        }
        """
        try:
            msg_type = msg.get("MessageType")
            if msg_type != "PositionReport":
                return None

            meta = msg.get("MetaData", {})
            position = msg.get("Message", {}).get("PositionReport", {})

            mmsi = meta.get("MMSI")
            if not mmsi:
                return None

            lat = position.get("Latitude")
            lon = position.get("Longitude")

            if lat is None or lon is None:
                return None

            heading = position.get("TrueHeading")
            if heading == 511:  # Not available
                heading = None

            return AISTarget(
                mmsi=mmsi,
                name=meta.get("ShipName", "").strip(),
                lat=lat,
                lon=lon,
                cog=position.get("Cog", 0.0),
                sog=position.get("Sog", 0.0),
                heading=heading,
                ship_type=meta.get("ShipType", 0),
                source="online",
                timestamp=time.time()
            )

        except Exception as e:
            logger.debug(f"[AIS] Error parsing AISStream message: {e}")
            return None

    # =========================================================================
    # TARGET MANAGEMENT
    # =========================================================================

    def _update_target(self, target: AISTarget) -> None:
        """Update or add a target to the store."""
        # Skip targets with no position
        if target.lat == 0.0 and target.lon == 0.0:
            return

        existing = self.targets.get(target.mmsi)

        if existing:
            # Merge: keep name/type if new data is missing them
            if not target.name and existing.name:
                target.name = existing.name
            if target.ship_type == 0 and existing.ship_type != 0:
                target.ship_type = existing.ship_type
            # In merged mode, prefer local data (usually more accurate)
            if self.source_mode == AISSource.MERGED and existing.source == "local" and target.source == "online":
                # Only update if online data is significantly newer
                if target.timestamp - existing.timestamp < 30:
                    return

        self.targets[target.mmsi] = target

    # =========================================================================
    # BACKGROUND WORKERS
    # =========================================================================

    async def _prune_worker(self) -> None:
        """Periodically remove stale targets."""
        while self._running:
            try:
                await asyncio.sleep(30)  # Check every 30 seconds

                now = time.time()
                stale_mmsis = [
                    mmsi for mmsi, target in self.targets.items()
                    if now - target.timestamp > self.stale_timeout_seconds
                ]

                for mmsi in stale_mmsis:
                    del self.targets[mmsi]

                if stale_mmsis:
                    logger.debug(f"[AIS] Pruned {len(stale_mmsis)} stale targets")

            except asyncio.CancelledError:
                break
            except Exception as e:
                logger.error(f"[AIS] Prune worker error: {e}")

    async def _broadcast_worker(self) -> None:
        """Periodically broadcast target updates to WebSocket clients."""
        while self._running:
            try:
                await asyncio.sleep(self.broadcast_interval_seconds)

                if not self.enabled or not self.targets:
                    continue

                # Build target list (only targets with valid positions)
                targets_list = [
                    target.to_dict() for target in self.targets.values()
                    if target.lat != 0.0 or target.lon != 0.0
                ]

                if not targets_list:
                    continue

                message = json.dumps({
                    "type": "ais.targets",
                    "timestamp": time.time(),
                    "count": len(targets_list),
                    "targets": targets_list
                })

                await self.broadcast_callback(message)

            except asyncio.CancelledError:
                break
            except Exception as e:
                logger.error(f"[AIS] Broadcast worker error: {e}")

    # =========================================================================
    # CONFIGURATION
    # =========================================================================

    def configure(self, config: dict) -> None:
        """
        Update configuration from WebSocket command.

        Expected config format:
        {
            "type": "ais.configure",
            "enabled": true,
            "source": "local" | "online" | "merged",
            "local_host": "192.168.0.127",
            "local_port": 10110,
            "api_key": "your-api-key",
            "stale_timeout": 600
        }
        """
        logger.info(f"[AIS] Received configuration update: {config}")

        # Track if we need to restart sources
        restart_sources = False

        # Update enabled state
        new_enabled = config.get("enabled", self.enabled)
        if new_enabled != self.enabled:
            self.enabled = new_enabled
            restart_sources = True

        # Update source mode
        new_source = config.get("source", self.source_mode.value)
        try:
            new_source_mode = AISSource(new_source)
            if new_source_mode != self.source_mode:
                self.source_mode = new_source_mode
                restart_sources = True
        except ValueError:
            logger.warning(f"[AIS] Invalid source mode: {new_source}")

        # Update local configuration
        new_host = config.get("local_host", self.local_host)
        new_port = config.get("local_port", self.local_port)
        if new_host != self.local_host or new_port != self.local_port:
            self.local_host = new_host
            self.local_port = int(new_port)
            restart_sources = True

        # Update online configuration
        new_api_key = config.get("api_key")
        if new_api_key and new_api_key != self.online_api_key:
            self.online_api_key = new_api_key
            restart_sources = True

        # Update stale timeout
        new_timeout = config.get("stale_timeout")
        if new_timeout:
            self.stale_timeout_seconds = int(new_timeout)

        # Restart sources if needed
        if restart_sources and self._running:
            asyncio.create_task(self._restart_sources())

    async def _restart_sources(self) -> None:
        """Restart data sources with new configuration."""
        logger.info("[AIS] Restarting data sources...")
        await self._stop_sources()

        if self.enabled:
            await self._start_sources()

    def get_status(self) -> dict:
        """Get current aggregator status."""
        return {
            "type": "ais.config",
            "enabled": self.enabled,
            "source": self.source_mode.value,
            "local_host": self.local_host,
            "local_port": self.local_port,
            "local_connected": self._local_transport is not None,
            "online_connected": self._online_ws is not None and not self._online_ws.closed if self._online_ws else False,
            "target_count": len(self.targets),
            "stale_timeout": self.stale_timeout_seconds
        }


class AISUDPProtocol(asyncio.DatagramProtocol):
    """UDP protocol handler for AIS-catcher data."""

    def __init__(self, callback: Callable[[bytes, tuple], None]):
        self.callback = callback

    def datagram_received(self, data: bytes, addr: tuple) -> None:
        """Handle incoming UDP datagram."""
        self.callback(data, addr)

    def error_received(self, exc: Exception) -> None:
        """Handle protocol errors."""
        logger.warning(f"[AIS] UDP error: {exc}")
