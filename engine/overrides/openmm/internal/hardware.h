// Shadows OpenMM's hardware.h for the WebAssembly build (found first on the include path).
//
// Two things differ in a browser:
//  - there is no cpuid instruction, so we select upstream's stub probe;
//  - thread pools sized from the machine's core count would spawn a Web Worker per core,
//    per pool. Default-sized pools get one thread; the CPU platform's pool is sized
//    explicitly through its "Threads" property instead.
#ifndef PM_OPENMM_HARDWARE_OVERRIDE_H_
#define PM_OPENMM_HARDWARE_OVERRIDE_H_

#define __PNACL__ 1
#define getNumProcessors pm_upstream_getNumProcessors
#include_next "openmm/internal/hardware.h"
#undef getNumProcessors
#undef __PNACL__

static int getNumProcessors() {
    return 1;
}

#endif
