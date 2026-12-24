# Voice assistant edge glow

The existing speech overlay uses a Siri-inspired edge glow. The effect stays
inside the Ionic phone shell, does not intercept pointer events, and is removed
with the overlay. CSS runs the animation; Angular does not update every frame.
Hidden documents and the command list pause it. Reduced motion keeps a static rim.

Visual and technique references (MIT projects, independently adapted):

- https://github.com/brunnolou/glowing - masked gradient borders and layered blur.
- https://github.com/jacobamobin/AppleIntelligenceGlowEffect - iPhone color rim.
- Reference animation: https://raw.githubusercontent.com/jacobamobin/AppleIntelligenceGlowEffect/main/ReadMe/IphoneDemo.gif

The production implementation adds no third-party runtime dependency.
