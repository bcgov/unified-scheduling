using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using Mapster;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Unified.Db;
using Unified.UserManagement.Models;

namespace Unified.UserManagement.Controllers;

/// <summary>
/// Used to fetch Locations, plus expire locations. These locations are inserted by JCDataUpdaterService.
/// </summary>
[Route("api/[controller]")]
[ApiController]
public class LocationController(UnifiedDbContext Db) : ControllerBase
{
    [HttpGet]
    [Route("all")]
    public async Task<ActionResult<List<LocationDto>>> AllLocations()
    {
        var locations = await Db
            .Locations
            // This original filter was a hack to remove "Expired" location in SS (https://github.com/bcgov/sheriff-scheduling/pull/158)
            /**
             The correct fix to properly expire locations and to expand the design of the expiry date mechanism
                1. Update JC Sync to not reactivate expired locations
                  * Add a new "Present" in JC Response attribute to track JC ownership
                  * JC Sync expire locations is likely an unwanted mechanism and should be removed or revised with better requirements.
                    The expire non-returned locations does not align with the intended expiry mechanism and should be reconsidered as this does not work with manual locations.
                2. This query's Where clause should be changed to exclude expired locations based on the designed expiry date mechanism.
                3. Possible production data cleanup to assign the appropriate expiry dates to existing locations (likely `RegionId is null`).
             */
            .Where(l => l.RegionId != null)
            .OrderBy(l => l.Name)
            .ToListAsync();
        return Ok(locations.Adapt<List<LocationDto>>());
    }
}
