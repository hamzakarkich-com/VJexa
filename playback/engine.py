"""One shared scene; each playing clip is a layer. Preview and output both view this scene."""
from PySide6.QtCore import QObject, QSizeF, Qt, QUrl, QVariantAnimation, Signal
from PySide6.QtGui import QColor
from PySide6.QtMultimedia import QAudioOutput, QMediaPlayer
from PySide6.QtMultimediaWidgets import QGraphicsVideoItem
from PySide6.QtWidgets import QGraphicsScene

class Layer:
    def __init__(self, clip, scene, z):
        self.clip, self.enabled, self.anim = clip, True, None
        self.item = QGraphicsVideoItem(); self.item.setSize(QSizeF(1920, 1080)); self.item.setZValue(z)
        scene.addItem(self.item)
        self.player, self.audio = QMediaPlayer(), QAudioOutput()
        self.player.setAudioOutput(self.audio); self.player.setVideoOutput(self.item)
        self.player.setSource(QUrl.fromLocalFile(clip["path"]))
        self.apply()

    def apply(self):
        c = self.clip
        self.audio.setVolume(c["volume"] / 100)
        self.audio.setMuted(c["mute"] or not self.enabled)
        self.item.setOpacity(c["opacity"] / 100); self.item.setVisible(self.enabled)
        self.player.setLoops(QMediaPlayer.Infinite if c["loop"] else 1)

class Engine(QObject):
    changed = Signal()
    error = Signal(str)

    def __init__(self):
        super().__init__()
        self.scene = QGraphicsScene(0, 0, 1920, 1080); self.scene.setBackgroundBrush(Qt.black)
        self.black = self.scene.addRect(0, 0, 1920, 1080, Qt.NoPen, QColor("black"))
        self.black.setZValue(1e9); self.black.hide()
        self.layers, self.parallel, self.z, self.fade = [], False, 0, 0

    def trigger(self, clip):
        old = [l for l in self.layers if not self.parallel or l.clip is clip]
        if not self.fade:
            for l in old: self.stop(l)
        while len(self.layers) >= 6: self.stop(self.layers[0])  # cap decoders
        self.z += 1
        layer = Layer(clip, self.scene, self.z); self.layers.append(layer)
        layer.player.errorOccurred.connect(lambda _e, msg: self._fail(layer, msg))
        layer.player.playbackStateChanged.connect(lambda _s: self.changed.emit())
        layer.player.mediaStatusChanged.connect(
            lambda s: s == QMediaPlayer.EndOfMedia and not clip["loop"] and self.stop(layer))
        if self.fade:
            layer.item.setOpacity(0)
            a = layer.anim = QVariantAnimation(self)
            a.setDuration(self.fade); a.setStartValue(0.0); a.setEndValue(clip["opacity"] / 100)
            a.valueChanged.connect(layer.item.setOpacity)
            a.finished.connect(lambda: [self.stop(l) for l in old])
            a.start()
        layer.player.play(); self.changed.emit()

    def _fail(self, layer, msg):
        self.stop(layer); self.error.emit(f"Cannot play {layer.clip['name']}: {msg}")

    def stop(self, layer):
        if layer not in self.layers: return
        self.layers.remove(layer)
        if layer.anim: layer.anim.stop()
        layer.player.blockSignals(True); layer.player.stop()
        self.scene.removeItem(layer.item); layer.player.deleteLater()
        self.changed.emit()

    def stop_all(self):
        for l in list(self.layers): self.stop(l)
