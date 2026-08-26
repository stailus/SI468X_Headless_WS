/*
    Live audio player is part of 3LAS (Low Latency Live Audio Streaming)
    https://github.com/JoJoBond/3LAS
*/
var LiveAudioPlayer = /** @class */ (function () {
    function LiveAudioPlayer(audio, logger, maxVolume, startOffset, variableSpeed) {
        if (maxVolume === void 0) { maxVolume = 1.0; }
        if (startOffset === void 0) { startOffset = 0.33; }
        if (variableSpeed === void 0) { variableSpeed = false; }
        this.Audio = audio;
        this.Logger = logger;
        this.MaxVolume = maxVolume;
        this.StartOffset = startOffset;
        this.VariableSpeed = variableSpeed;
        // Set speed to default
        this.PlaybackSpeed = 1.0;
        // Keep track of scheduled source nodes so they can be stopped on resync
        this.ActiveSources = [];
        // Reset variable for scheduling times
        this.NextScheduleTime = 0.0;
        // Create gain node for volume control
        this.Amplification = this.Audio.createGain();
        // Set volume to max
        this.Amplification.gain.value = 1.0;
        // Connect gain node to context
        this.Amplification.connect(this.Audio.destination);
    }
    Object.defineProperty(LiveAudioPlayer.prototype, "Volume", {
        get: function () {
            // Get volume from gain node
            return this.Amplification.gain.value;
        },
        set: function (value) {
            // Clamp value to [1e-20 ; MaxVolume]
            if (value > 1.0)
                value = this.MaxVolume;
            else if (value <= 0.0)
                value = 1e-20;
            // Cancel any scheduled ramps
            this.Amplification.gain.cancelScheduledValues(this.Audio.currentTime);
            // Change volume following a ramp (more userfriendly)
            this.Amplification.gain.exponentialRampToValueAtTime(value, this.Audio.currentTime + 0.5);
        },
        enumerable: false,
        configurable: true
    });
    // Recieves an audiobuffer and schedules it for seamless playback
    LiveAudioPlayer.prototype.PushBuffer = function (buffer) {
        // Check if this is the first buffer we received
        if (this.NextScheduleTime == 0.0) {
            // Start playing [StartOffset] s from now
            this.NextScheduleTime = this.Audio.currentTime + this.StartOffset;
        }
        var currentTime = this.Audio.currentTime;
        var offset = this.NextScheduleTime - currentTime;
        // Safety net: if we drifted too far behind or ahead, resync cleanly instead of glitching.
        // Falling behind would otherwise trigger endless partial skips (audible stutter),
        // falling ahead means latency grows unboundedly (buffer bloat).
        if (offset < -LiveAudioPlayer.ResyncBehindThreshold) {
            this.Logger.Log("Playback fell behind by " + Math.round(-offset * 1000) + " ms, forcing resync.");
            this.ForceResync();
            return;
        }
        else if (offset > LiveAudioPlayer.ResyncAheadThreshold) {
            this.Logger.Log("Playback latency grew to " + Math.round(offset * 1000) + " ms, forcing resync.");
            this.ForceResync();
            return;
        }
        var duration;
        if (this.VariableSpeed)
            duration = buffer.duration / this.PlaybackSpeed; // Use duration adjusted for playback speed
        else
            duration = buffer.duration; // Use regular duration
        // Before creating a buffer and scheduling playback, check if playing this buffer makes sense at all
        // If a buffer should have been started so far in the past that it would have finished playing by now, we are better of skipping it.
        // But we still need to move the time forward to keep future timings right.
        if (this.NextScheduleTime + duration > currentTime) {
            var skipDurationTime = void 0;
            // If the playback start time is in the past but the playback end time is in the future, we need to partially play the buffer.
            if (currentTime >= this.NextScheduleTime) {
                // Calculate the time we need to skip (+ a small cushion so we land back on schedule)
                skipDurationTime = currentTime - this.NextScheduleTime + LiveAudioPlayer.SkipCushion;
            }
            else {
                // No skipping needed
                skipDurationTime = 0.0;
            }
            // Check if we'd skip the whole buffer anyway
            if (skipDurationTime < duration) {
                var self_1 = this;
                // Create new audio source for the buffer
                var sourceNode_1 = this.Audio.createBufferSource();
                // Make sure the node deletes itself after playback and is removed from the active list
                sourceNode_1.onended = function (_ev) {
                    var idx = self_1.ActiveSources.indexOf(sourceNode_1);
                    if (idx >= 0)
                        self_1.ActiveSources.splice(idx, 1);
                    sourceNode_1.disconnect();
                };
                // Prevent looping (the standard says that it should be off by default)
                sourceNode_1.loop = false;
                // Pass audio data to source
                sourceNode_1.buffer = buffer;
                //Connect the source to the gain node
                sourceNode_1.connect(this.Amplification);
                if (this.VariableSpeed) {
                    // Proportional drift correction:
                    // Continuously steer the schedule offset back towards [StartOffset].
                    // The correction is limited to +/- [SpeedCorrectionFactor] (0.02% pitch shift),
                    // which covers real-world clock drift while staying far below audible.
                    var offsetError = offset - this.StartOffset;
                    var targetSpeed = 1.0 + (offsetError / LiveAudioPlayer.OffsetVariance) * LiveAudioPlayer.SpeedCorrectionFactor;
                    if (targetSpeed > 1.0 + LiveAudioPlayer.SpeedCorrectionFactor)
                        targetSpeed = 1.0 + LiveAudioPlayer.SpeedCorrectionFactor;
                    else if (targetSpeed < 1.0 - LiveAudioPlayer.SpeedCorrectionFactor)
                        targetSpeed = 1.0 - LiveAudioPlayer.SpeedCorrectionFactor;
                    // Smooth the correction so speed changes do not step audibly
                    this.PlaybackSpeed += (targetSpeed - this.PlaybackSpeed) * LiveAudioPlayer.SpeedSmoothing;
                    duration = buffer.duration / this.PlaybackSpeed;
                    // Set playback speed
                    sourceNode_1.playbackRate.value = this.PlaybackSpeed;
                }
                // Schedule playback
                sourceNode_1.start(this.NextScheduleTime + skipDurationTime, skipDurationTime);
                // Keep track of the scheduled source so it can be dropped on resync
                this.ActiveSources.push(sourceNode_1);
            }
            else {
                this.Logger.Log("Skipped buffer because it became too old.");
            }
        }
        else {
            this.Logger.Log("Skipped buffer because it was too old.");
        }
        // Move time forward
        this.NextScheduleTime += duration;
    };
    // Stops all currently scheduled sources and resets scheduling state,
    // so playback restarts cleanly at [StartOffset] from the live edge
    LiveAudioPlayer.prototype.ForceResync = function () {
        var sources = this.ActiveSources;
        this.ActiveSources = [];
        for (var i = 0; i < sources.length; i++) {
            try {
                sources[i].onended = null;
                sources[i].stop();
            }
            catch (_e) { }
            try {
                sources[i].disconnect();
            }
            catch (_e) { }
        }
        this.PlaybackSpeed = 1.0;
        this.NextScheduleTime = 0.0;
    };
    LiveAudioPlayer.prototype.Reset = function () {
        this.ForceResync();
    };
    LiveAudioPlayer.prototype.CheckBeforeDecode = function (playbackLength) {
        if (this.NextScheduleTime == 0)
            return true;
        return this.NextScheduleTime + playbackLength > this.Audio.currentTime;
    };
    // Crystal oscillator have a variance of about +/- 20ppm
    // So worst case would be a difference of 40ppm between two oscillators.
    // Real-world capture devices (USB, tuner hardware) can drift further than that,
    // so we allow up to +/-200ppm correction (0.02% pitch shift, far below audible).
    LiveAudioPlayer.SpeedCorrectionFactor = 200 / 1.0e6;
    // Full correction is applied when the offset error reaches +/- [OffsetVariance]
    LiveAudioPlayer.OffsetVariance = 0.2;
    // Smoothing factor per pushed buffer to avoid audible speed steps
    LiveAudioPlayer.SpeedSmoothing = 0.25;
    // If playback falls this far behind the schedule, resync instead of stuttering on skips
    LiveAudioPlayer.ResyncBehindThreshold = 0.4;
    // If playback latency grows beyond this, drop the backlog and resync
    LiveAudioPlayer.ResyncAheadThreshold = 3.0;
    // Extra cushion (seconds) added when partially skipping a buffer
    LiveAudioPlayer.SkipCushion = 0.05;
    return LiveAudioPlayer;
}());