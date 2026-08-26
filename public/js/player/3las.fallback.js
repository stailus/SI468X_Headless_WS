/*
    Socket fallback is part of 3LAS (Low Latency Live Audio Streaming)
    https://github.com/JoJoBond/3LAS
*/
var Fallback_Settings = /** @class */ (function () {
    function Fallback_Settings() {
        this.Formats = [
            { "Mime": "audio/mpeg", "Name": "mp3" },
            { "Mime": "audio/wave", "Name": "wav" }
        ];
        this.MaxVolume = 1.0;
        this.AutoCorrectSpeed = true;
        this.InitialBufferLength = 2.5;
    }
    return Fallback_Settings;
}());
var Fallback = /** @class */ (function () {
    function Fallback(logger, settings) {
        this.Logger = logger;
        if (!this.Logger) {
            this.Logger = new Logging(null, null);
        }
        // Create audio context
        if (typeof AudioContext !== "undefined")
            this.Audio = new AudioContext();
        else if (typeof webkitAudioContext !== "undefined")
            this.Audio = new webkitAudioContext();
        else if (typeof mozAudioContext !== "undefined")
            this.Audio = new mozAudioContext();
        else {
            this.Logger.Log('3LAS: Browser does not support "AudioContext".');
            throw new Error();
        }
        this.Settings = settings;
        this.Logger.Log("Detected: " +
            (OSName == "MacOSX" ? "Mac OSX" : (OSName == "Unknown" ? "Unknown OS" : OSName)) + ", " +
            (BrowserName == "IE" ? "Internet Explorer" : (BrowserName == "NativeChrome" ? "Chrome legacy" : (BrowserName == "Unknown" ? "Unknown Browser" : BrowserName))));
        this.SelectedFormatMime = "";
        this.SelectedFormatName = "";
        for (var i = 0; i < this.Settings.Formats.length; i++) {
            if (!AudioFormatReader.CanDecodeTypes([this.Settings.Formats[i].Mime]))
                continue;
            this.SelectedFormatMime = this.Settings.Formats[i].Mime;
            this.SelectedFormatName = this.Settings.Formats[i].Name;
            break;
        }
        if (this.SelectedFormatMime == "" || this.SelectedFormatName == "") {
            this.Logger.Log("None of the available MIME types are supported.");
            throw new Error();
        }
        this.Logger.Log("Using websocket fallback with MIME: " + this.SelectedFormatMime);
        try {
            this.Player = new LiveAudioPlayer(this.Audio, this.Logger, this.Settings.MaxVolume, this.Settings.InitialBufferLength, this.Settings.AutoCorrectSpeed);
            this.Logger.Log("Init of LiveAudioPlayer succeeded");
        }
        catch (e) {
            this.Logger.Log("Init of LiveAudioPlayer failed: " + e);
            throw new Error();
        }
        try {
            this.FormatReader = AudioFormatReader.Create(this.SelectedFormatMime, this.Audio, this.Logger, this.OnReaderError.bind(this), this.Player.CheckBeforeDecode, this.OnReaderDataReady.bind(this), AudioFormatReader.DefaultSettings());
            this.Logger.Log("Init of AudioFormatReader succeeded");
        }
        catch (e) {
            this.Logger.Log("Init of AudioFormatReader failed: " + e);
            throw new Error();
        }
        this.PacketModCounter = 0;
        this.VisibilityHandler = null;
    }
    Fallback.prototype.Init = function (webSocket) {
        this.MobileUnmute();
        this.WebSocket = webSocket;
        this.WebSocket?.Send(JSON.stringify({
            "type": "fallback",
            "data": this.SelectedFormatName
        }));
        this.InstallVisibilityHandler();
    };
    Fallback.prototype.MobileUnmute = function () {
        var amplification = this.Audio.createGain();
        // Set volume to max
        amplification.gain.value = 1.0;
        // Connect gain node to context
        amplification.connect(this.Audio.destination);
        // Create one second buffer with silence		
        var audioBuffer = this.Audio.createBuffer(2, this.Audio.sampleRate, this.Audio.sampleRate);
        // Create new audio source for the buffer
        var sourceNode = this.Audio.createBufferSource();
        // Make sure the node deletes itself after playback
        sourceNode.onended = function (_ev) {
            sourceNode.disconnect();
            amplification.disconnect();
        };
        // Pass audio data to source
        sourceNode.buffer = audioBuffer;
        // Connect the source to the gain node
        sourceNode.connect(amplification);
        // Play source		
        sourceNode.start();
    };
    Object.defineProperty(Fallback.prototype, "Volume", {
        get: function () {
            return this.Player.Volume / this.Settings.MaxVolume;
        },
        set: function (value) {
            this.Player.Volume = value * this.Settings.MaxVolume;
        },
        enumerable: false,
        configurable: true
    });
    // Callback functions from format reader
    Fallback.prototype.OnReaderError = function () {
        this.Logger.Log("Reader error: Decoding failed.");
    };
    Fallback.prototype.OnReaderDataReady = function () {
        while (this.FormatReader.SamplesAvailable()) {
            this.Player.PushBuffer(this.FormatReader.PopSamples());
        }
    };
    // Callback function from socket connection
    Fallback.prototype.OnSocketError = function (message) {
    };
    Fallback.prototype.OnSocketConnect = function () {
    };
    Fallback.prototype.OnSocketDisconnect = function () {
    };
    Fallback.prototype.OnSocketDataReady = function (data) {
        this.PacketModCounter++;
        if (this.PacketModCounter > 100) {
            if (this.ActivityCallback)
                this.ActivityCallback();
            this.PacketModCounter = 0;
        }
        this.FormatReader.PushData(new Uint8Array(data));
    };
    // Called when the server reports that audio chunks had to be dropped.
    // The encoded stream now contains a hole, so purge everything and restart at the live edge.
    Fallback.prototype.HandleStreamGap = function () {
        this.Logger.Log("Stream gap reported by server, resynchronizing.");
        this.FormatReader.PurgeData();
        this.Player.Reset();
    };
    // While a tab is hidden, browsers throttle timers heavily (down to one tick per
    // minute), which made the old interval-based focus checker purge data spuriously.
    // Instead we now only act on real visibility changes: if the audio context got
    // suspended in the background, resume it and jump straight back to the live edge.
    Fallback.prototype.InstallVisibilityHandler = function () {
        if (this.VisibilityHandler)
            return;
        var self = this;
        this.VisibilityHandler = function () {
            if (!document.hidden) {
                self.Logger.Log("Tab visible again.");
                if (self.Audio && self.Audio.state === 'suspended') {
                    self.Logger.Log("Audio context was suspended, resuming at live edge.");
                    self.FormatReader.PurgeData();
                    self.Player.Reset();
                    self.Audio.resume().catch(function () { });
                }
            }
        };
        document.addEventListener('visibilitychange', this.VisibilityHandler);
    };
    Fallback.prototype.Reset = function () {
        if (this.VisibilityHandler) {
            document.removeEventListener('visibilitychange', this.VisibilityHandler);
            this.VisibilityHandler = null;
        }
        this.FormatReader.Reset();
        this.Player.Reset();
        this.WebSocket = null;
    };
    return Fallback;
}());
