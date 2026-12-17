# GuardianWay working instructions

## Creating implementation plans

When the user asks to create a plan for a GuardianWay backlog task:

1. Start in `D:\GuardianWay-Context`. Find the backlog ID in the requirements workbook and read its description, acceptance criteria, dependencies, stories, and use cases. Consult the business report where relevant.
2. Read related existing `BL-xxx_Plan.md` files in that folder and follow their structure, level of detail, and naming convention.
3. Inspect the current repository implementation. Explain any differences between older plans and the code that is actually available; base the new plan on the current implementation.
4. Create the implementation plan as `D:\GuardianWay-Context\BL-xxx_Plan.md`, in the same folder as the other plans, unless the user explicitly specifies another destination.
5. Verify the saved file and provide its path. Distinguish planned implementation checks from checks actually run.

A request to create a plan authorizes writing the plan; implement the feature only when requested. Follow this sequence for future plan requests without asking the user to repeat the context-folder location.
