// Thin C interface over OpenMM for the browser.
//
// One simulation at a time. Lengths cross this boundary in angstroms (float32),
// energies in kJ/mol, time in picoseconds. OpenMM itself works in nanometres.
//
// Two ways to build a system:
//   pm_create_from_xml  - an all-atom System serialized by OpenMM's XmlSerializer
//                         (written by pipeline/prep_md_system.py with a real force field)
//   pm_create_cg        - a coarse-grained bead model assembled from arrays
//                         (bonds, angles, torsions, per-pair Lennard-Jones contacts)
//
// Pulling is a harmonic tether per particle (force group 1), so the reported
// potential energy (force group 0) never includes the user's hand.

#include "OpenMM.h"
#include "openmm/serialization/XmlSerializer.h"
#include "ReferencePlatform.h"
#include "CpuPlatform.h"
#include <emscripten.h>
#include <cmath>
#include <map>
#include <sstream>
#include <string>
#include <vector>

using namespace OpenMM;

namespace {

const double NM_PER_A = 0.1;
const double A_PER_NM = 10.0;

System* g_system = nullptr;
Integrator* g_integrator = nullptr;
Context* g_context = nullptr;
CustomExternalForce* g_pull = nullptr;
bool g_pullDirty = false;
int g_numParticles = 0;
std::string g_error;
std::string g_platformName;

void destroy() {
    delete g_context;
    delete g_integrator;
    delete g_system; // owns its forces, including g_pull
    g_context = nullptr;
    g_integrator = nullptr;
    g_system = nullptr;
    g_pull = nullptr;
    g_numParticles = 0;
}

void ensurePlatforms() {
    static bool done = false;
    if (done)
        return;
    done = true;
    bool hasReference = false;
    for (int i = 0; i < Platform::getNumPlatforms(); i++)
        if (Platform::getPlatform(i).getName() == "Reference")
            hasReference = true;
    if (!hasReference)
        Platform::registerPlatform(new ReferencePlatform());
    // Registered directly: the upstream helper gates on an x86 cpuid probe.
    Platform::registerPlatform(new CpuPlatform());
}

// integratorKind: 0 = Langevin (middle scheme, thermostatted), 1 = Verlet (energy conserving)
// platformKind:   0 = CPU (SIMD + threads), 1 = Reference (scalar, double precision)
int finishCreate(const float* positionsA, int integratorKind, int platformKind, double temperatureK,
                 double frictionPerPs, double stepFs, int threads, int seed) {
    g_numParticles = g_system->getNumParticles();

    g_pull = new CustomExternalForce("0.5*pk*((x-px)^2+(y-py)^2+(z-pz)^2)");
    g_pull->addPerParticleParameter("pk");
    g_pull->addPerParticleParameter("px");
    g_pull->addPerParticleParameter("py");
    g_pull->addPerParticleParameter("pz");
    std::vector<double> none(4, 0.0);
    for (int i = 0; i < g_numParticles; i++)
        g_pull->addParticle(i, none);
    g_pull->setForceGroup(1);
    g_system->addForce(g_pull);
    g_pullDirty = false;

    double stepPs = stepFs * 0.001;
    if (integratorKind == 1) {
        g_integrator = new VerletIntegrator(stepPs);
    } else {
        LangevinMiddleIntegrator* langevin = new LangevinMiddleIntegrator(temperatureK, frictionPerPs, stepPs);
        langevin->setRandomNumberSeed(seed);
        g_integrator = langevin;
    }

    ensurePlatforms();
    std::map<std::string, std::string> properties;
    Platform* platform;
    if (platformKind == 1) {
        platform = &Platform::getPlatformByName("Reference");
    } else {
        platform = &Platform::getPlatformByName("CPU");
        properties["Threads"] = std::to_string(threads < 1 ? 1 : threads);
    }
    g_context = new Context(*g_system, *g_integrator, *platform, properties);
    g_platformName = platform->getName();

    std::vector<Vec3> positions(g_numParticles);
    for (int i = 0; i < g_numParticles; i++)
        positions[i] = Vec3(positionsA[3 * i], positionsA[3 * i + 1], positionsA[3 * i + 2]) * NM_PER_A;
    g_context->setPositions(positions);
    g_context->applyConstraints(1e-5);
    if (integratorKind != 1 || temperatureK > 0)
        g_context->setVelocitiesToTemperature(temperatureK, seed);
    return g_numParticles;
}

template <typename F>
int guarded(F body) {
    try {
        g_error.clear();
        return body();
    } catch (const std::exception& e) {
        g_error = e.what();
    } catch (...) {
        g_error = "unknown error";
    }
    return -1;
}

} // namespace

extern "C" {

EMSCRIPTEN_KEEPALIVE const char* pm_last_error() {
    return g_error.c_str();
}

EMSCRIPTEN_KEEPALIVE const char* pm_version() {
    static std::string v = "OpenMM " + Platform::getOpenMMVersion();
    return v.c_str();
}

EMSCRIPTEN_KEEPALIVE const char* pm_platform() {
    return g_platformName.c_str();
}

EMSCRIPTEN_KEEPALIVE void pm_destroy() {
    destroy();
}

EMSCRIPTEN_KEEPALIVE int pm_create_from_xml(const char* systemXml, const float* positionsA, int integratorKind,
                                            int platformKind, double temperatureK, double frictionPerPs,
                                            double stepFs, int threads, int seed) {
    return guarded([&]() {
        destroy();
        std::istringstream stream(systemXml);
        g_system = XmlSerializer::deserialize<System>(stream);
        return finishCreate(positionsA, integratorKind, platformKind, temperatureK, frictionPerPs, stepFs, threads, seed);
    });
}

// Coarse-grained bead model. Index arrays are flat (2, 3, 4 and 2 ints per term).
//   bondParams:    r0 [A], k [kJ/mol/nm^2]          (E = k/2 (r-r0)^2)
//   angleParams:   theta0 [rad], k [kJ/mol/rad^2]
//   torsionParams: periodicity, phase [rad], k [kJ/mol]
//   beadParams:    sigma [A], epsilon [kJ/mol]      (generic bead-bead Lennard-Jones)
//   contactParams: sigma [A], epsilon [kJ/mol]      (per-pair Lennard-Jones replacing the generic one)
EMSCRIPTEN_KEEPALIVE int pm_create_cg(int n, const float* positionsA, const float* masses,
                                      int nBonds, const int* bondIdx, const float* bondParams,
                                      int nAngles, const int* angleIdx, const float* angleParams,
                                      int nTorsions, const int* torsionIdx, const float* torsionParams,
                                      const float* beadParams,
                                      int nContacts, const int* contactIdx, const float* contactParams,
                                      double cutoffA, int integratorKind, int platformKind, double temperatureK,
                                      double frictionPerPs, double stepFs, int threads, int seed) {
    return guarded([&]() {
        destroy();
        g_system = new System();
        for (int i = 0; i < n; i++)
            g_system->addParticle(masses[i]);

        HarmonicBondForce* bonds = new HarmonicBondForce();
        for (int i = 0; i < nBonds; i++)
            bonds->addBond(bondIdx[2 * i], bondIdx[2 * i + 1], bondParams[2 * i] * NM_PER_A, bondParams[2 * i + 1]);
        g_system->addForce(bonds);

        HarmonicAngleForce* angles = new HarmonicAngleForce();
        for (int i = 0; i < nAngles; i++)
            angles->addAngle(angleIdx[3 * i], angleIdx[3 * i + 1], angleIdx[3 * i + 2], angleParams[2 * i], angleParams[2 * i + 1]);
        g_system->addForce(angles);

        PeriodicTorsionForce* torsions = new PeriodicTorsionForce();
        for (int i = 0; i < nTorsions; i++)
            torsions->addTorsion(torsionIdx[4 * i], torsionIdx[4 * i + 1], torsionIdx[4 * i + 2], torsionIdx[4 * i + 3],
                                 (int) torsionParams[3 * i], torsionParams[3 * i + 1], torsionParams[3 * i + 2]);
        g_system->addForce(torsions);

        NonbondedForce* nonbonded = new NonbondedForce();
        for (int i = 0; i < n; i++)
            nonbonded->addParticle(0.0, beadParams[2 * i] * NM_PER_A, beadParams[2 * i + 1]);
        // Bonded neighbours (1-2, 1-3) never see the generic bead-bead term.
        for (int i = 0; i < nBonds; i++)
            nonbonded->addException(bondIdx[2 * i], bondIdx[2 * i + 1], 0.0, 0.1, 0.0, true);
        for (int i = 0; i < nAngles; i++)
            nonbonded->addException(angleIdx[3 * i], angleIdx[3 * i + 2], 0.0, 0.1, 0.0, true);
        for (int i = 0; i < nContacts; i++)
            nonbonded->addException(contactIdx[2 * i], contactIdx[2 * i + 1], 0.0,
                                    contactParams[2 * i] * NM_PER_A, contactParams[2 * i + 1], true);
        if (cutoffA > 0) {
            nonbonded->setNonbondedMethod(NonbondedForce::CutoffNonPeriodic);
            nonbonded->setCutoffDistance(cutoffA * NM_PER_A);
        } else {
            nonbonded->setNonbondedMethod(NonbondedForce::NoCutoff);
        }
        g_system->addForce(nonbonded);

        return finishCreate(positionsA, integratorKind, platformKind, temperatureK, frictionPerPs, stepFs, threads, seed);
    });
}

EMSCRIPTEN_KEEPALIVE int pm_num_particles() {
    return g_numParticles;
}

// Tether particle `index` to a point with spring constant k [kJ/mol/nm^2]. k = 0 releases it.
EMSCRIPTEN_KEEPALIVE int pm_set_pull(int index, double k, double xA, double yA, double zA) {
    return guarded([&]() {
        if (!g_pull || index < 0 || index >= g_numParticles)
            throw OpenMMException("pm_set_pull: no such particle");
        std::vector<double> params = {k, xA * NM_PER_A, yA * NM_PER_A, zA * NM_PER_A};
        g_pull->setParticleParameters(index, index, params);
        g_pullDirty = true;
        return 0;
    });
}

EMSCRIPTEN_KEEPALIVE int pm_step(int steps) {
    return guarded([&]() {
        if (!g_context)
            throw OpenMMException("pm_step: no simulation");
        if (g_pullDirty) {
            g_pull->updateParametersInContext(*g_context);
            g_pullDirty = false;
        }
        g_integrator->step(steps);
        return 0;
    });
}

EMSCRIPTEN_KEEPALIVE int pm_minimize(double toleranceKjPerMolNm, int maxIterations) {
    return guarded([&]() {
        if (!g_context)
            throw OpenMMException("pm_minimize: no simulation");
        if (g_pullDirty) {
            g_pull->updateParametersInContext(*g_context);
            g_pullDirty = false;
        }
        LocalEnergyMinimizer::minimize(*g_context, toleranceKjPerMolNm, maxIterations);
        return 0;
    });
}

EMSCRIPTEN_KEEPALIVE int pm_get_positions(float* outA) {
    return guarded([&]() {
        if (!g_context)
            throw OpenMMException("pm_get_positions: no simulation");
        State state = g_context->getState(State::Positions);
        const std::vector<Vec3>& positions = state.getPositions();
        for (int i = 0; i < g_numParticles; i++) {
            outA[3 * i] = (float) (positions[i][0] * A_PER_NM);
            outA[3 * i + 1] = (float) (positions[i][1] * A_PER_NM);
            outA[3 * i + 2] = (float) (positions[i][2] * A_PER_NM);
        }
        return 0;
    });
}

EMSCRIPTEN_KEEPALIVE int pm_set_positions(const float* positionsA) {
    return guarded([&]() {
        if (!g_context)
            throw OpenMMException("pm_set_positions: no simulation");
        std::vector<Vec3> positions(g_numParticles);
        for (int i = 0; i < g_numParticles; i++)
            positions[i] = Vec3(positionsA[3 * i], positionsA[3 * i + 1], positionsA[3 * i + 2]) * NM_PER_A;
        g_context->setPositions(positions);
        return 0;
    });
}

// out[0] potential energy without the pull tethers, out[1] kinetic energy [kJ/mol],
// out[2] simulated time [ps], out[3] instantaneous temperature [K], out[4] pull energy [kJ/mol]
EMSCRIPTEN_KEEPALIVE int pm_get_state(double* out) {
    return guarded([&]() {
        if (!g_context)
            throw OpenMMException("pm_get_state: no simulation");
        State all = g_context->getState(State::Energy);
        State pull = g_context->getState(State::Energy, false, 1 << 1);
        double kinetic = all.getKineticEnergy();
        int dof = 3 * g_numParticles - g_system->getNumConstraints();
        for (int i = 0; i < g_numParticles; i++)
            if (g_system->getParticleMass(i) == 0)
                dof -= 3;
        out[0] = all.getPotentialEnergy() - pull.getPotentialEnergy();
        out[1] = kinetic;
        out[2] = all.getTime();
        out[3] = dof > 0 ? 2.0 * kinetic / (dof * 0.0083144626) : 0.0;
        out[4] = pull.getPotentialEnergy();
        return 0;
    });
}

EMSCRIPTEN_KEEPALIVE int pm_set_temperature(double temperatureK) {
    return guarded([&]() {
        LangevinMiddleIntegrator* langevin = dynamic_cast<LangevinMiddleIntegrator*>(g_integrator);
        if (!langevin)
            throw OpenMMException("pm_set_temperature: integrator has no thermostat");
        langevin->setTemperature(temperatureK);
        return 0;
    });
}

EMSCRIPTEN_KEEPALIVE int pm_set_velocities_to_temperature(double temperatureK, int seed) {
    return guarded([&]() {
        if (!g_context)
            throw OpenMMException("pm_set_velocities_to_temperature: no simulation");
        g_context->setVelocitiesToTemperature(temperatureK, seed);
        return 0;
    });
}

} // extern "C"
