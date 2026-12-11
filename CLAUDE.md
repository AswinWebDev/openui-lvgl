# OpenUI for LVGL — instructions for Claude Code

Builder: **Aswin Vinod**. Goal: win **Best Renderer** at Burn The Chat.

1. Read [01_HACKATHON_BRIEF.md](01_HACKATHON_BRIEF.md) for the rules, transcript and deadline. Read [RENDERER_BRIEF.md](RENDERER_BRIEF.md) for the technical milestones and judging demo.
2. Follow [README.md](README.md) to install the locked dependencies and reproduce the baseline. Windows users can run the starter under WSL2. The expected test moves a native slider from 40 to 41 before the final label arrives and verifies its focus and value.
3. Build the reusable LVGL adapter and interactive simulator. Start with nested layouts, stable widget identity and input preservation, then add forms, actions and conformance tests. Test a second OpenUI program using the same adapter.
4. Record which checks pass on the simulator and which have been run on physical hardware. Use measured numbers for timing, memory and spec coverage.
5. Keep development private. Prepare install instructions, working examples, coverage results, video script and submission copy for Aswin. Aswin handles public release and posting.
