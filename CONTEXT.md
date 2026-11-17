# Eddy

Eddy lets an owner create, edit and inspect motion compositions through manual editing and agent authoring. A project continues across those activities.

## Language

**Owner**: The durable Eddy workspace/data identity. Independently authenticated Site and MCP identities receive access through explicit application authorization mappings; provider tokens are not ownership, and access revocation does not delete projects.

**Project**: The continuing identity of a composition and its owner, published revisions, authoring runs and media.
_Avoid_: Session, document, revision as synonyms for the project.

**Composition document**: The editable description of a composition's elements, timing, appearance and media references.

**Committed/published revision**: A user-meaningful accepted version of a project's editable composition that belongs to reconstructable project history. Manual acceptance occurs through Save version or promotion of the exact manual draft chosen for agent handoff; publication does not mean public access, and autosave alone is not a commit.
_Avoid_: Autosave, source revision, draft build as synonyms.

**Recovery checkpoint**: An automatically persisted working state used to recover or continue unfinished work. Its existence does not make it a permanent historical commitment.
_Avoid_: Published revision merely because it has a revision number.

**Authoring run**: One attempt to create or revise a project in response to a request. The current product calls this a composition session; it is distinct from a browser connection.
_Avoid_: Project, browser session.

**Browser executor**: A browser available to perform compilation or rendering for a project. Its presence and execution assignment are distinct from authority to author or publish project state.

**Run source**: The files used to produce a composition during one authoring run. They may contain authored code or be generated from an edited document; a source revision identifies a saved version within that run, not a project revision.

**Historical authored source**: The original authored files associated with the revision they produced. They remain available for provenance and inspection but cease to be the current content authority after later manual edits.

**Draft**: Work that has not been published as a project revision. A saved draft is distinct from edits that exist only in an open editor.

**Build**: A recorded result of producing a composition document from a particular run's saved source.
_Avoid_: Published revision, exported video.

**Project context**: The brief, hard constraints and brand guidance that inform authoring. It is distinct from the editable composition and from an individual run's change request.

**Asset**: Media belonging to a project that can be used by its composition or authoring work. An acknowledged upload remains a project asset until explicitly removed or the project is deleted; removing it from reuse does not release media still needed by retained history.

**Project snapshot**: A portable copy of one editable composition state, optionally accompanied by packaged media. It is distinct from the project's complete history.

**Run history**: The recorded request, source/build evidence and operation history of an authoring run. It describes recorded actions, not an agent's private reasoning.

**Archived project**: A project removed from the normal active workspace without changing its identity, retained history or retention obligations. Returning it to the workspace does not create a new project or revision lineage.

**Deleted project**: A project removed by the explicit irreversible Delete action, with no user or administrator project recovery. Remaining backup bytes do not confer a right to restore it, and there is no Trash/recovery window.
_Avoid_: Physically erased as a synonym; physical reclamation can finish later.

**Project reclamation**: Removal of stored representations after they are proved unnecessary for retained project state, recovery, provenance or other protected obligations. It is distinct from deciding that a project or its information is no longer retained.
